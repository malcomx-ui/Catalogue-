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
  isPaymentStatusValue,
  isPlaceholderPrn,
  mergeMissingMortgageFields,
  resolveEffectivePrnStatus,
} from '../utils/mortgageDuplicate';

import {
  MortgagePaymentHistoryEntry,
  computeDueBalance,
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

async function ensureOpbViewAuthorized(effectiveUser: any): Promise<boolean> {
  if (!effectiveUser) return false;
  if (hasBuiltInMortgageViewAccess(effectiveUser)) return true;
  if (hasEffectiveMortgageBankAccess(effectiveUser, 'Opportunity Bank')) return true;
  const status = await MortgageAccessService.checkMyAccess(effectiveUser);
  return Boolean(status.hasViewAccess && status.approvedBanks.includes('Opportunity Bank'));
}

export const OPB_MORTGAGES_COLLECTION = 'opb_mortgages';
export const OPB_MORTGAGES_API_BASE = '/api/opb-mortgages';
export const OPB_BANK_NAME = 'Opportunity Bank';

export const OPB_LOCAL_STORAGE_KEY = 'mk_opb_mortgages_cache_v1';
const OPB_BANK_BRANCHES_STORAGE_KEY = 'mk_opb_bank_branches_v1';
const missingOpbCollections = new Set<string>();

function readSavedOpbBankBranches(): string[] {
  try {
    const raw = localStorage.getItem(OPB_BANK_BRANCHES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const fromStorage = Array.isArray(parsed) ? parsed : [];
    const fromRecords = readLocalOpbMortgages().map((r) => r?.bank_branch_station);
    return mergeDistinctBankBranches(fromStorage, fromRecords);
  } catch {
    return [];
  }
}

function rememberOpbBankBranches(candidates: Array<string | null | undefined>): string[] {
  const merged = mergeDistinctBankBranches(readSavedOpbBankBranches(), candidates);
  try {
    localStorage.setItem(OPB_BANK_BRANCHES_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // ignore storage quota
  }
  return merged;
}

export const OPB_TYPE_OF_MORTGAGE_OPTIONS = [
  'Fresh mortgage',
  'Further charge',
  'Third party mortgage',
  'Mortgage & Release',
] as const;

export const OPB_PAYMENT_STATUS_OPTIONS = [
  'Paid',
  'Unpaid',
  'Partially Paid',
] as const;

export type OpbPaymentStatus = (typeof OPB_PAYMENT_STATUS_OPTIONS)[number];

export function normalizeOpbTypeOfMortgage(raw?: any): string {
  const clean = String(raw ?? '').trim();
  if (!clean) return '';
  const presetMatch = OPB_TYPE_OF_MORTGAGE_OPTIONS.find(
    (opt) => opt.toLowerCase() === clean.toLowerCase()
  );
  return presetMatch || clean;
}

export function normalizeOpbPaymentStatus(
  rawStatus?: any,
  amountPaid = 0,
  grandTotal = 0,
  dateOfPayment = ''
): OpbPaymentStatus {
  const clean = String(rawStatus ?? '').trim().toLowerCase();
  if (clean === 'paid' || clean === 'fully paid' || clean === 'settled') return 'Paid';
  if (
    clean === 'partially paid' ||
    clean === 'partial' ||
    clean === 'part paid' ||
    clean === 'partially_paid' ||
    clean.includes('partial')
  ) {
    return 'Partially Paid';
  }
  if (clean === 'unpaid' || clean === 'not paid' || clean === 'pending payment') return 'Unpaid';
  if (amountPaid > 0) {
    return grandTotal > 0 && amountPaid < grandTotal ? 'Partially Paid' : 'Paid';
  }
  if (String(dateOfPayment || '').trim()) return 'Paid';
  return 'Unpaid';
}

export function normalizeOpbStatus(rawStatus?: any, hasReturnDate = false): OpbPaymentStatus {
  return normalizeOpbPaymentStatus(rawStatus, 0, 0, hasReturnDate ? 'paid' : '');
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

export function formatExactOpbPrn(raw: any): string {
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

export function splitOpbPrns(raw: any): string[] {
  if (isPlaceholderPrn(raw)) return [];
  if (typeof raw === 'number') {
    const single = formatExactOpbPrn(raw);
    return single && !isPlaceholderPrn(single) ? [single] : [];
  }
  const str = String(raw).replace(/\u00a0/g, ' ').trim();
  if (!str || isPlaceholderPrn(str)) return [];
  const sanitized = str.replace(/(^|[/,;\n\s])n\s*\/\s*a(?=$|[/,;\n\s])/gi, '$1');
  if (!sanitized.includes('/')) {
    const single = formatExactOpbPrn(sanitized);
    return single && !isPlaceholderPrn(single) ? [single] : [];
  }
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const segment of sanitized.split('/')) {
    const formatted = formatExactOpbPrn(segment);
    if (!formatted || isPlaceholderPrn(formatted)) continue;
    const key = formatted.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      parts.push(formatted);
    }
  }
  return parts;
}

export function normalizeOpbPrnString(raw: any): string {
  return splitOpbPrns(raw).join(' / ');
}

export function validateOpbRequiredFields(raw: Record<string, any>): {
  prn: string;
  borrower_name: string;
  errors: string[];
  fieldErrors: { prn?: string; borrower_name?: string };
} {
  const borrower_name = String(raw?.borrower_name ?? raw?.client_name ?? '').trim();
  const prn = normalizeOpbPrnString(raw?.prn ?? '');
  const errors: string[] = [];
  const fieldErrors: { prn?: string; borrower_name?: string } = {};
  if (!borrower_name) {
    fieldErrors.borrower_name = 'Client / Borrower Name is required.';
    errors.push(fieldErrors.borrower_name);
  }
  return { prn, borrower_name, errors, fieldErrors };
}

export interface OpbMortgageRecord {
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
  type_of_mortgage: string;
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
  status_of_payment: OpbPaymentStatus;
  file_lifecycle_status: MortgageFileLifecycleStatus;
  settled_date?: string;
  settlement_ref?: string;
  settled_by?: string;
  prn_status?: PrnPaymentStatus;
  payment_status_prn?: PrnPaymentStatus;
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

async function buildOpbAuthHeaders(userProfile?: any): Promise<Record<string, string>> {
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

function readLocalOpbMortgages(): OpbMortgageRecord[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(OPB_LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalOpbMortgages(items: OpbMortgageRecord[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (items.length > 400) {
      window.localStorage.removeItem(OPB_LOCAL_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(OPB_LOCAL_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

function upsertLocalOpbMortgage(record: OpbMortgageRecord): OpbMortgageRecord {
  const existing = readLocalOpbMortgages();
  const idx = existing.findIndex((item) => String(item.id) === String(record.id));
  if (idx >= 0) {
    existing[idx] = { ...existing[idx], ...record };
  } else {
    existing.unshift(record);
  }
  writeLocalOpbMortgages(existing);
  return record;
}

function upsertLocalOpbBatch(records: OpbMortgageRecord[]): void {
  if (!Array.isArray(records) || records.length === 0) return;
  const existing = readLocalOpbMortgages();
  const byId = new Map<string, OpbMortgageRecord>();
  existing.forEach((item) => {
    if (item?.id) byId.set(String(item.id), item);
  });
  records.forEach((rec) => {
    if (!rec?.id) return;
    const prev = byId.get(String(rec.id));
    byId.set(String(rec.id), prev ? { ...prev, ...rec } : rec);
  });
  writeLocalOpbMortgages(Array.from(byId.values()));
}

function deleteLocalOpbMortgage(id: string): void {
  const filtered = readLocalOpbMortgages().filter((item) => String(item.id) !== String(id));
  writeLocalOpbMortgages(filtered);
}

export function removeLocalOpbMortgageCacheById(id: string): void {
  if (!id) return;
  deleteLocalOpbMortgage(id);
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

export function normalizeOpbRecord(raw: any): OpbMortgageRecord {
  const meta = parseMetaObj(raw?.metadata);
  const bsd = parseMetaObj(raw?.bank_specific_data || meta.bank_specific_data);
  const created = raw?.created_at || raw?.created || new Date().toISOString();
  const updated = raw?.updated_at || raw?.updated || created;

  const dateOfReturn = String(raw?.date_of_return ?? meta.date_of_return ?? '').trim();
  const dateOfPayment = String(raw?.date_of_payment ?? meta.date_of_payment ?? '').trim();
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

  const amountPaid = toNum(raw?.amount_paid ?? meta.amount_paid ?? bsd.amount_paid);
  const typeOfMortgage = normalizeOpbTypeOfMortgage(
    raw?.type_of_mortgage ?? meta.type_of_mortgage ?? bsd.type_of_mortgage ?? ''
  );
  const statusOfPayment = normalizeOpbPaymentStatus(
    raw?.status_of_payment ??
      meta.status_of_payment ??
      bsd.status_of_payment ??
      raw?.payment_status ??
      meta.payment_status ??
      raw?.status ??
      meta.status,
    amountPaid,
    grandTotal,
    dateOfPayment
  );

  const firmBranch = String(
    raw?.firm_branch_station ?? meta.firm_branch_station ?? raw?.branch_name ?? meta.branch_name ?? ''
  ).trim();
  const prn = normalizeOpbPrnString(raw?.prn ?? meta.prn ?? '');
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

  const dueBalance = computeDueBalance(grandTotal, amountPaid);
  const paymentHistory = normalizePaymentHistory(
    meta.payment_history ?? raw?.payment_history,
    grandTotal,
    amountPaid
  );
  const lifecycle = extractMortgageLifecycleState({ ...raw, metadata: meta });
  const { statutory_disbursements: _ignoredStat, ...restRaw } = raw || {};
  const { statutory_disbursements: _ignoredMetaStat, ...cleanMeta } = meta;
  const normalizedMeta: Record<string, any> = {
    ...cleanMeta,
    due_balance: dueBalance,
    file_lifecycle_status: lifecycle.file_lifecycle_status,
    settled_date: lifecycle.settled_date,
    settlement_ref: lifecycle.settlement_ref,
    settled_by: lifecycle.settled_by,
    ...(lifecycle.lifecycle_history.length > 0 ? { lifecycle_history: lifecycle.lifecycle_history } : {}),
    ...(paymentHistory.length > 0 ? { payment_history: paymentHistory } : {}),
  };

  return {
    ...cleanMeta,
    ...restRaw,
    id: String(raw?.id || ''),
    bank_name: OPB_BANK_NAME,
    client_bank_name: OPB_BANK_NAME,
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
    type_of_mortgage: typeOfMortgage,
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
    prn_status: resolveEffectivePrnStatus(
      prn,
      raw?.prn_status ||
        raw?.PRN_Status ||
        raw?.payment_status_prn ||
        meta.prn_status ||
        meta.PRN_Status ||
        meta.payment_status_prn ||
        bsd.prn_status ||
        bsd.PRN_Status ||
        bsd.payment_status_prn
    ),
    date_of_payment: dateOfPayment,
    date_of_return: dateOfReturn,
    comments: String(
      raw?.comments ||
        raw?.remarks ||
        raw?.comments_remarks ||
        raw?.notes ||
        meta.comments ||
        meta.remarks ||
        meta.comments_remarks ||
        meta.notes ||
        bsd.comments ||
        bsd.remarks ||
        bsd.notes ||
        ''
    ).trim(),
    department: String(raw?.department ?? meta.department ?? 'Banking & Securities').trim(),
    assigned_lawyer_name: String(raw?.assigned_lawyer_name ?? meta.assigned_lawyer_name ?? '').trim(),
    assigned_lawyer_id: String(raw?.assigned_lawyer_id ?? meta.assigned_lawyer_id ?? '').trim(),
    metadata: normalizedMeta,
    created_at: created,
    updated_at: updated,
  };
}

function buildOpbPbPayload(record: Record<string, any>): Record<string, any> {
  const norm = normalizeOpbRecord(record);
  const existingMeta = parseMetaObj(record?.metadata);
  const {
    statutory_disbursements: _ignoredMetaStat,
    status: _ignoredMetaStatus,
    payment_status_prn: _ignoredLegacyPrnStatus,
    PRN_Status: _ignoredCapPrnStatus,
    remarks: _ignoredMetaRemarks,
    comments_remarks: _ignoredMetaCommentsRemarks,
    notes: _ignoredMetaNotes,
    ...cleanMeta
  } = existingMeta;

  const structuredFields = {
    bank_name: OPB_BANK_NAME,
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
    type_of_mortgage: norm.type_of_mortgage,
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
    status_of_payment: norm.status_of_payment,
    file_lifecycle_status: normalizeMortgageLifecycleStatus(norm.file_lifecycle_status),
    settled_date: norm.settled_date || '',
    settlement_ref: norm.settlement_ref || '',
    settled_by: norm.settled_by || '',
    prn_status: norm.prn_status || '',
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
      payment_history: normalizedHistory,
      lifecycle_history: lifecycleState.lifecycle_history,
    },
  };
}

const OPB_CORE_REQUIRED_PB_FIELDS = new Set(['borrower_name', 'branch_id']);

async function safeOpbPbMutation(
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
          ? await pb.collection(OPB_MORTGAGES_COLLECTION).update(recordId, attemptBody, { requestKey: null })
          : await pb.collection(OPB_MORTGAGES_COLLECTION).create(attemptBody, { requestKey: null });
      missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
      clearCollectionMissing(OPB_MORTGAGES_COLLECTION);
      return { data: saved, error: null };
    } catch (err: any) {
      lastErr = err;
      if (isMissingCollectionError(err)) {
        missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
        return {
          data: null,
          error: {
            message:
              'Collection opb_mortgages has not been created in the central database yet. Your entry was saved to the firm register; create the opb_mortgages collection in the central database to enable cross-computer sync.',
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
              'Collection opb_mortgages API rules are currently locked to Superusers only in the central database. Saved to the firm register; unlock the 5 opb_mortgages API rules (@request.auth.id != "") in the central database to enable cross-computer sync.',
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
                'PocketBase collection opb_mortgages currently requires a non-empty PRN. Uncheck "Nonempty" on the prn field in PocketBase Admin (https://pb.mkadvocates.ug/_/) to save records with a blank PRN.',
            },
          };
        }
        const hasCoreValidationErr = badKeys.some((k) => OPB_CORE_REQUIRED_PB_FIELDS.has(k));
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
    error: { message: formatPocketBaseError(lastErr, 'Failed to write to opb_mortgages.') },
  };
}

// Slim field projections excluding heavy `metadata` JSON blob for list/page/summary queries
export const OPB_LIST_FIELDS =
  'id,bank_name,record_year,month_sheet,date_of_instruction,date_of_receipt,bank_branch_station,firm_branch_station,branch_id,branch_name,prn,borrower_name,property_description,loan_amount,type_of_mortgage,stamp_duty,extra_copies,registration_fee,other_fees,bank_charges,transport,total_disbursements,legal_fees,vat_18,grand_total,amount_paid,due_balance,status_of_payment,file_lifecycle_status,settled_date,settlement_ref,settled_by,prn_status,date_of_payment,date_of_return,comments,department,assigned_lawyer_name,assigned_lawyer_id,created,updated';

export const OPB_SUMMARY_FIELDS =
  'id,loan_amount,file_lifecycle_status,record_year,month_sheet,date_of_instruction,date_of_receipt,bank_branch_station,firm_branch_station,branch_id,branch_name,prn,prn_status,created,updated';

export const OPB_PREVIEW_MINIMAL_FIELDS =
  'id,borrower_name,property_description,prn,prn_status,updated';

export interface OpbPreviewMinimalRecord {
  id: string;
  borrower_name: string;
  property_description: string;
  prn: string;
  prn_status: PrnPaymentStatus;
  updated: string;
}

const OPB_DUPLICATE_FIELDS = 'id,borrower_name,property_description,prn,prn_status';

const OPB_SWR_SESSION_KEY = 'mk_opb_swr_pages_v2';
const OPB_SWR_TTL_MS = 60_000;
const OPB_SWR_MAX_MEMORY_ENTRIES = 40;
const OPB_SWR_MAX_SESSION_ENTRIES = 8;

const OPB_MONTH_TO_NUM: Record<string, string> = {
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

export interface OpbMortgagesPageResult {
  data: OpbMortgageRecord[];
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

export interface OpbCollectionSyncInfo {
  ok: boolean;
  changed: boolean;
  totalItems: number;
  latestId: string;
  latestUpdated: string;
  watermark: string;
}

interface OpbSwrEntry {
  value: OpbMortgagesPageResult;
  storedAt: number;
}

const opbPageSwrMemoryCache = new Map<string, OpbSwrEntry>();
let lastKnownOpbWatermark: {
  totalItems: number;
  latestId: string;
  latestUpdated: string;
  watermark: string;
  checkedAt: number;
} | null = null;

function readOpbSwrSessionStore(): Record<string, OpbSwrEntry> {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return {};
    const raw = window.sessionStorage.getItem(OPB_SWR_SESSION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeOpbSwrSessionStore(store: Record<string, OpbSwrEntry>): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    const entries = Object.entries(store)
      .sort((a, b) => (b[1]?.storedAt || 0) - (a[1]?.storedAt || 0))
      .slice(0, OPB_SWR_MAX_SESSION_ENTRIES);
    if (entries.length === 0) {
      window.sessionStorage.removeItem(OPB_SWR_SESSION_KEY);
      return;
    }
    window.sessionStorage.setItem(OPB_SWR_SESSION_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore sessionStorage quota errors
  }
}

function getOpbSwrCacheEntry(cacheKey: string): OpbMortgagesPageResult | null {
  const now = Date.now();
  const mem = opbPageSwrMemoryCache.get(cacheKey);
  if (mem) {
    if (now - mem.storedAt <= OPB_SWR_TTL_MS) {
      return mem.value;
    }
    opbPageSwrMemoryCache.delete(cacheKey);
  }
  const sessionStore = readOpbSwrSessionStore();
  const sess = sessionStore[cacheKey];
  if (sess && now - sess.storedAt <= OPB_SWR_TTL_MS && sess.value) {
    opbPageSwrMemoryCache.set(cacheKey, sess);
    return sess.value;
  }
  return null;
}

function setOpbSwrCacheEntry(cacheKey: string, value: OpbMortgagesPageResult): void {
  const entry: OpbSwrEntry = { value, storedAt: Date.now() };
  opbPageSwrMemoryCache.set(cacheKey, entry);
  if (opbPageSwrMemoryCache.size > OPB_SWR_MAX_MEMORY_ENTRIES) {
    const oldestKey = opbPageSwrMemoryCache.keys().next().value;
    if (oldestKey) opbPageSwrMemoryCache.delete(oldestKey);
  }
  const sessionStore = readOpbSwrSessionStore();
  sessionStore[cacheKey] = {
    storedAt: entry.storedAt,
    value: {
      ...value,
      allRecordIds: value.allRecordIds.length <= 200 ? value.allRecordIds : [],
    },
  };
  writeOpbSwrSessionStore(sessionStore);
}

export function pruneRecordFromOpbSwrCache(recordId: string): void {
  const targetId = String(recordId || '').trim();
  if (!targetId) return;
  lastKnownOpbWatermark = null;
  for (const [key, entry] of opbPageSwrMemoryCache.entries()) {
    const prevRows = entry.value.data || [];
    const removedRow = prevRows.find((r) => String(r.id) === targetId);
    const hadId = Boolean(removedRow) || (entry.value.allRecordIds || []).includes(targetId);
    if (hadId) {
      const nextRows = prevRows.filter((r) => String(r.id) !== targetId);
      const removedLoan = Number(removedRow?.loan_amount ?? removedRow?.facility_amount ?? 0) || 0;
      opbPageSwrMemoryCache.set(key, {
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
  const sessionStore = readOpbSwrSessionStore();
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
    writeOpbSwrSessionStore(sessionStore);
  }
}

function buildOpbPageCacheKey(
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
  return `opb:mortgages:page:${activeUserKey}:${isBranchScoped}:${effectiveBranchKey}:${safePage}:${safePageSize}:${lifecycleFilter}:${searchQ}:${monthFilter}:${yearFilter}:${dateFromFilter}:${dateToFilter}:${mkOfficeFilter.toLowerCase()}:${bankBranchFilter.toLowerCase()}:${paymentStatusPrnFilter.toLowerCase()}`;
}

function buildOpbPbServerFilter(params: {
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
    const monthNum = OPB_MONTH_TO_NUM[params.monthFilter];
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
      `(prn ~ "${qEsc}" || borrower_name ~ "${qEsc}" || type_of_mortgage ~ "${qEsc}" || property_description ~ "${qEsc}" || bank_branch_station ~ "${qEsc}" || firm_branch_station ~ "${qEsc}" || branch_name ~ "${qEsc}" || status_of_payment ~ "${qEsc}" || prn_status ~ "${qEsc}" || comments ~ "${qEsc}")`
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

export function invalidateOpbMortgageCache(): void {
  invalidatePbCache(`pb:list:${OPB_MORTGAGES_COLLECTION}`);
  invalidatePbCache(`pb:page:${OPB_MORTGAGES_COLLECTION}`);
  invalidatePbCache('opb:mortgages:');
  invalidatePbCache('mortgage:summaries:');
  opbPageSwrMemoryCache.clear();
  lastKnownOpbWatermark = null;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(OPB_SWR_SESSION_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export const OpbMortgageService = {
  getCachedOpbPageSnapshot(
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
  ): OpbMortgagesPageResult | null {
    const cacheKey = buildOpbPageCacheKey(userProfile, options);
    return getOpbSwrCacheEntry(cacheKey);
  },

  async checkOpbCollectionSync(userProfile?: any): Promise<OpbCollectionSyncInfo> {
    const effectiveUser = getEffectiveUser(userProfile);
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    const canReadPbDirectly =
      !isBranchScoped &&
      hasBuiltInMortgageViewAccess(effectiveUser) &&
      Boolean(pb.authStore.isValid && pb.authStore.token);

    if (!canReadPbDirectly || missingOpbCollections.has(OPB_MORTGAGES_COLLECTION)) {
      return {
        ok: false,
        changed: false,
        totalItems: lastKnownOpbWatermark?.totalItems ?? 0,
        latestId: lastKnownOpbWatermark?.latestId ?? '',
        latestUpdated: lastKnownOpbWatermark?.latestUpdated ?? '',
        watermark: lastKnownOpbWatermark?.watermark ?? '',
      };
    }

    try {
      const probe = await safePbGetPage<any>(OPB_MORTGAGES_COLLECTION, 1, 1, {
        sort: '-updated',
        fields: 'id,updated',
        skipCache: true,
        cacheTtlMs: 0,
      });
      if (probe.error || probe.missingCollection) {
        return {
          ok: false,
          changed: false,
          totalItems: lastKnownOpbWatermark?.totalItems ?? 0,
          latestId: lastKnownOpbWatermark?.latestId ?? '',
          latestUpdated: lastKnownOpbWatermark?.latestUpdated ?? '',
          watermark: lastKnownOpbWatermark?.watermark ?? '',
        };
      }
      const top = probe.items[0];
      const latestId = String(top?.id || '');
      const latestUpdated = String(top?.updated || '');
      const watermark = `${probe.totalItems}:${latestId}:${latestUpdated}`;
      const changed = Boolean(lastKnownOpbWatermark && lastKnownOpbWatermark.watermark !== watermark);
      if (changed) {
        invalidateOpbMortgageCache();
      }
      lastKnownOpbWatermark = {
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
        totalItems: lastKnownOpbWatermark?.totalItems ?? 0,
        latestId: lastKnownOpbWatermark?.latestId ?? '',
        latestUpdated: lastKnownOpbWatermark?.latestUpdated ?? '',
        watermark: lastKnownOpbWatermark?.watermark ?? '',
      };
    }
  },

  async fetchOpbSummaryFacets(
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
    const cacheKey = `opb:mortgages:facets:${activeUserKey}`;
    return cachedPbRequest(
      cacheKey,
      async () => {
        const pbRes = await safePbGetFullList<any>(OPB_MORTGAGES_COLLECTION, {
          fields: OPB_SUMMARY_FIELDS,
          pageSize: 500,
          maxPages: 100,
          skipCache: options?.forceRefresh,
          cacheTtlMs: 30000,
        });
        if (pbRes.missingCollection) {
          missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
          return {
            totalCount: 0,
            totalLoan: 0,
            activeCount: 0,
            settledCount: 0,
            activeTotalLoan: 0,
            settledTotalLoan: 0,
            availableYears: [],
            availableMkOffices: [],
            availableBankBranches: readSavedOpbBankBranches(),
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
            availableBankBranches: readSavedOpbBankBranches(),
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
        lastKnownOpbWatermark = {
          totalItems: rows.length,
          latestId,
          latestUpdated,
          watermark: `${rows.length}:${latestId}:${latestUpdated}`,
          checkedAt: Date.now(),
        };
        const distinctBranches = rememberOpbBankBranches(extractDistinctBankBranches(rows));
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

  async fetchOpbMortgages(
    userProfile?: any,
    options?: {
      branchId?: string;
      branchName?: string;
      forceRefresh?: boolean;
      includeMetadata?: boolean;
    }
  ): Promise<OpbMortgageRecord[]> {
    const effectiveUser = getEffectiveUser(userProfile);
    const activeUserKey = String(effectiveUser?.id || effectiveUser?.email || 'anon').trim().toLowerCase();
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    const assignedBranch = resolveBranchMeta(
      effectiveUser?.branchId || (effectiveUser as any)?.branch_id,
      effectiveUser?.branchName || (effectiveUser as any)?.branch_name || (effectiveUser as any)?.branch
    );
    const effectiveBranchKey = isBranchScoped ? assignedBranch.id : options?.branchId || 'all';
    const includeMetadata = options?.includeMetadata === true;
    const cacheKey = `opb:mortgages:all:${activeUserKey}:${isBranchScoped}:${effectiveBranchKey}:${includeMetadata ? 'full' : 'slim'}`;

    return cachedPbRequest(
      cacheKey,
      async () => {
        if (!(await ensureOpbViewAuthorized(effectiveUser))) {
          return [];
        }

        if (options?.forceRefresh) {
          missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
          clearCollectionMissing(OPB_MORTGAGES_COLLECTION);
          invalidatePbCache(`pb:list:${OPB_MORTGAGES_COLLECTION}`);
          invalidatePbCache(`pb:page:${OPB_MORTGAGES_COLLECTION}`);
        }

        const buildAuthoritativeList = (rawItems: any[]): OpbMortgageRecord[] => {
          const byId = new Map<string, OpbMortgageRecord>();
          rawItems.forEach((raw) => {
            if (!raw) return;
            const norm = normalizeOpbRecord(raw);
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

        if (canReadPbDirectly && !missingOpbCollections.has(OPB_MORTGAGES_COLLECTION)) {
          try {
            const pbRes = await safePbGetFullList<any>(OPB_MORTGAGES_COLLECTION, {
              sort: '-created',
              fields: includeMetadata ? undefined : OPB_LIST_FIELDS,
              pageSize: 200,
              maxPages: 100,
              skipCache: options?.forceRefresh,
              cacheTtlMs: 20000,
            });
            if (pbRes.missingCollection) {
              missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
            } else if (!pbRes.error && Array.isArray(pbRes.data)) {
              missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
              const results = buildAuthoritativeList(pbRes.data);
              writeLocalOpbMortgages(results);
              return results;
            }
          } catch {
            // Fall through to server endpoint which reconciles via PocketBase superuser token
          }
        }

        // 2. Authoritative server reconciliation (`/api/opb-mortgages`) for branch-scoped viewers or fallback
        try {
          const authHeaders = await buildOpbAuthHeaders(effectiveUser);
          const qs = new URLSearchParams();
          if (options?.forceRefresh) qs.set('sync', '1');
          if (!includeMetadata) qs.set('includeMetadata', '0');
          const res = await fetch(`${OPB_MORTGAGES_API_BASE}?${qs.toString()}`, { headers: authHeaders });
          const ct = res.headers.get('content-type') || '';
          if (res.ok && ct.includes('application/json')) {
            const json = await res.json();
            if (Array.isArray(json?.data) && json?.pbSynced !== false) {
              const results = buildAuthoritativeList(json.data);
              writeLocalOpbMortgages(results);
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
  async fetchOpbPreviewLookup(userProfile?: any): Promise<OpbPreviewMinimalRecord[]> {
    const effectiveUser = getEffectiveUser(userProfile);
    if (!(await ensureOpbViewAuthorized(effectiveUser))) {
      return [];
    }

    missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
    clearCollectionMissing(OPB_MORTGAGES_COLLECTION);

    const projectMinimal = (rawItems: any[]): OpbPreviewMinimalRecord[] => {
      const seen = new Set<string>();
      const out: OpbPreviewMinimalRecord[] = [];
      for (const raw of rawItems) {
        if (!raw) continue;
        const id = String(raw.id || '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const prn = normalizeOpbPrnString(raw.prn ?? '');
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
        const pbRes = await safePbGetFullList<any>(OPB_MORTGAGES_COLLECTION, {
          fields: OPB_PREVIEW_MINIMAL_FIELDS,
          pageSize: 500,
          maxPages: 100,
          skipCache: true,
          cacheTtlMs: 0,
        });
        if (pbRes.missingCollection) {
          missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
        } else if (!pbRes.error && Array.isArray(pbRes.data)) {
          return projectMinimal(pbRes.data);
        }
      } catch {
        // Fall through to authoritative server endpoint
      }
    }

    try {
      const authHeaders = await buildOpbAuthHeaders(effectiveUser);
      const res = await fetch(`${OPB_MORTGAGES_API_BASE}?sync=1&includeMetadata=0`, {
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
  async fetchOpbRecordsByIds(
    ids: string[],
    userProfile?: any
  ): Promise<Map<string, OpbMortgageRecord>> {
    const result = new Map<string, OpbMortgageRecord>();
    const uniqueIds = Array.from(
      new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean))
    );
    if (uniqueIds.length === 0) return result;

    const effectiveUser = getEffectiveUser(userProfile);
    if (!(await ensureOpbViewAuthorized(effectiveUser))) {
      return result;
    }

    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    const canReadPbDirectly =
      !isBranchScoped &&
      hasBuiltInMortgageViewAccess(effectiveUser) &&
      Boolean(pb.authStore.isValid && pb.authStore.token);

    if (canReadPbDirectly && !missingOpbCollections.has(OPB_MORTGAGES_COLLECTION)) {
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
              safePbGetPage<any>(OPB_MORTGAGES_COLLECTION, 1, batch.length + 5, {
                filter: batch.map((id) => `id="${escapePbFilterValue(id)}"`).join(' || '),
                fields: OPB_LIST_FIELDS,
                skipCache: true,
                cacheTtlMs: 0,
                strictFilter: true,
              })
            )
          );
          for (const pageRes of pages) {
            if (!pageRes.error && Array.isArray(pageRes.items)) {
              for (const raw of pageRes.items) {
                const norm = normalizeOpbRecord(raw);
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
      const authHeaders = await buildOpbAuthHeaders(effectiveUser);
      const res = await fetch(`${OPB_MORTGAGES_API_BASE}?sync=1&includeMetadata=0`, {
        headers: authHeaders,
      });
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const json = await res.json();
        if (Array.isArray(json?.data) && json?.pbSynced !== false) {
          for (const raw of json.data) {
            const id = String(raw?.id || '').trim();
            if (!id || !wanted.has(id)) continue;
            const norm = normalizeOpbRecord(raw);
            if (norm.id) result.set(norm.id, norm);
          }
        }
      }
    } catch {
      // Server unavailable
    }

    return result;
  },

  async fetchOpbMortgagesPage(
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
  ): Promise<OpbMortgagesPageResult> {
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
    const cacheKey = buildOpbPageCacheKey(userProfile, options);

    return cachedPbRequest(
      cacheKey,
      async () => {
        if (!(await ensureOpbViewAuthorized(effectiveUser))) {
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
          missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
          clearCollectionMissing(OPB_MORTGAGES_COLLECTION);
          invalidatePbCache(`pb:list:${OPB_MORTGAGES_COLLECTION}`);
          invalidatePbCache(`pb:page:${OPB_MORTGAGES_COLLECTION}`);
        }

        const canReadPbDirectly =
          !isBranchScoped &&
          hasBuiltInMortgageViewAccess(effectiveUser) &&
          Boolean(pb.authStore.isValid && pb.authStore.token);

        // 1. Fast Server-Side Paginated PocketBase Query (slim fields, no metadata blob — scales to 10,000+ rows)
        const serverFilterSpec = buildOpbPbServerFilter({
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
          !missingOpbCollections.has(OPB_MORTGAGES_COLLECTION) &&
          serverFilterSpec.canUseDirectServerPagination
        ) {
          try {
            const [pageRes, facets] = await Promise.all([
              safePbGetPage<any>(OPB_MORTGAGES_COLLECTION, safePage, safePageSize, {
                sort: '-created',
                filter: serverFilterSpec.filter || undefined,
                fields: OPB_LIST_FIELDS,
                skipCache: options?.forceRefresh,
                cacheTtlMs: 15000,
                strictFilter: true,
              }),
              this.fetchOpbSummaryFacets(effectiveUser, { forceRefresh: options?.forceRefresh }),
            ]);

            if (pageRes.missingCollection) {
              missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
            } else if (!pageRes.error) {
              missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
              const normalizedPage = pageRes.items
                .map((raw) => normalizeOpbRecord(raw))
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
                const scopedRows = await safePbGetFullList<any>(OPB_MORTGAGES_COLLECTION, {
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

              const result: OpbMortgagesPageResult = {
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
              setOpbSwrCacheEntry(cacheKey, result);
              return result;
            } else {
              pbDirectFilterFailed = true;
            }
          } catch {
            pbDirectFilterFailed = true;
          }
        }

        // 2. Server-side paginated endpoint fallback (branch-scoped viewers or unmigrated PB lifecycle column fallback)
        if (!canReadPbDirectly || missingOpbCollections.has(OPB_MORTGAGES_COLLECTION) || pbDirectFilterFailed) {
          try {
            const authHeaders = await buildOpbAuthHeaders(effectiveUser);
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

            const res = await fetch(`${OPB_MORTGAGES_API_BASE}?${qs.toString()}`, {
              headers: authHeaders,
            });
            const ct = res.headers.get('content-type') || '';
            if (res.ok && ct.includes('application/json')) {
              const json = await res.json();
              if (Array.isArray(json?.data) && json?.pbSynced !== false) {
                const pageRows = json.data
                  .map((raw: any) => normalizeOpbRecord(raw))
                  .filter((rec: OpbMortgageRecord) => Boolean(rec.id));
                const distinctBranches = rememberOpbBankBranches(
                  Array.isArray(json?.summary?.availableBankBranches)
                    ? json.summary.availableBankBranches
                    : extractDistinctBankBranches(pageRows)
                );
                const result: OpbMortgagesPageResult = {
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
                  allRecordIds: pageRows.map((rec: OpbMortgageRecord) => String(rec.id)),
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
                setOpbSwrCacheEntry(cacheKey, result);
                return result;
              }
            }
          } catch {
            // Fall through to slim list below
          }
        }

        // 3. Slim-projected filtered path (for complex alias/PRN-status filters — still excludes heavy metadata!)
        const allRecords = await this.fetchOpbMortgages(userProfile, {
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
          const normalizedPrns = splitOpbPrns(rec.prn).join(' ').toLowerCase();
          return (
            String(rec.prn || '').toLowerCase().includes(qLower) ||
            normalizedPrns.includes(qLower) ||
            String(rec.borrower_name || '').toLowerCase().includes(qLower) ||
            String(rec.type_of_mortgage || '').toLowerCase().includes(qLower) ||
            String(rec.bank_branch_station || '').toLowerCase().includes(qLower) ||
            String(rec.firm_branch_station || rec.branch_name || '').toLowerCase().includes(qLower) ||
            String(rec.property_description || '').toLowerCase().includes(qLower) ||
            String(rec.status_of_payment || '').toLowerCase().includes(qLower) ||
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
        const distinctBranches = rememberOpbBankBranches(extractDistinctBankBranches(allRecords));

        const result: OpbMortgagesPageResult = {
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
        setOpbSwrCacheEntry(cacheKey, result);
        return result;
      },
      15000,
      options?.forceRefresh
    );
  },

  getKnownBankBranches(): string[] {
    return readSavedOpbBankBranches();
  },

  async fetchKnownBankBranches(userProfile?: any): Promise<string[]> {
    const cached = readSavedOpbBankBranches();
    try {
      const pageRes = await this.fetchOpbMortgagesPage(userProfile, {
        page: 1,
        pageSize: 25,
      });
      return rememberOpbBankBranches([
        ...cached,
        ...(pageRes.availableBankBranches || []),
        ...pageRes.data.map((r) => r.bank_branch_station),
      ]);
    } catch {
      return cached;
    }
  },

  async fetchOpbSummary(
    year: number = new Date().getFullYear(),
    userProfile?: any,
    options?: { branchId?: string; branchName?: string; forceRefresh?: boolean }
  ): Promise<{ bank_name: string; file_count: number; total_loan: number }> {
    const records = await this.fetchOpbMortgages(userProfile, {
      ...options,
      includeMetadata: false,
    });
    const matching = records.filter((rec) => !rec.record_year || Number(rec.record_year) === year);
    const totalLoan = matching.reduce(
      (sum, rec) => sum + (Number(rec.loan_amount ?? rec.facility_amount ?? 0) || 0),
      0
    );
    return {
      bank_name: OPB_BANK_NAME,
      file_count: matching.length,
      total_loan: totalLoan,
    };
  },

  async fetchOpbMortgageById(id: string, userProfile?: any): Promise<OpbMortgageRecord | null> {
    if (!id) return null;
    const effectiveUser = getEffectiveUser(userProfile);
    if (!(await ensureOpbViewAuthorized(effectiveUser))) {
      return null;
    }
    if (isValidPbId(id) && pb.authStore.isValid && pb.authStore.token) {
      try {
        // Full record fetch (includes `metadata`) lazily on Details/Edit open
        const rec = await pb.collection(OPB_MORTGAGES_COLLECTION).getOne(id, { requestKey: null });
        if (rec) {
          missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
          clearCollectionMissing(OPB_MORTGAGES_COLLECTION);
          return normalizeOpbRecord(rec);
        }
      } catch (err: any) {
        if (isMissingCollectionError(err)) {
          missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
        } else if (Number(err?.status) === 404) {
          // Record was deleted in PocketBase: prune caches immediately and return null
          deleteLocalOpbMortgage(id);
          pruneRecordFromOpbSwrCache(id);
          invalidateOpbMortgageCache();
          return null;
        }
      }
    }
    try {
      const authHeaders = await buildOpbAuthHeaders(effectiveUser);
      const res = await fetch(`${OPB_MORTGAGES_API_BASE}/${encodeURIComponent(id)}`, {
        headers: authHeaders,
      });
      if (res.status === 404) {
        deleteLocalOpbMortgage(id);
        pruneRecordFromOpbSwrCache(id);
        invalidateOpbMortgageCache();
        return null;
      }
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const json = await res.json();
        if (json?.data) return normalizeOpbRecord(json.data);
      }
    } catch {
      // Fallback unavailable
    }
    return null;
  },

  async checkOpbDuplicate(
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

    if (canReadPbDirectly && !missingOpbCollections.has(OPB_MORTGAGES_COLLECTION)) {
      try {
        const prnFilter = prnTokens
          .slice(0, 6)
          .map((token) => `prn ~ "${escapePbFilterValue(token)}"`)
          .join(' || ');
        const narrowRes = await safePbGetPage<any>(OPB_MORTGAGES_COLLECTION, 1, 50, {
          filter: prnFilter,
          fields: OPB_DUPLICATE_FIELDS,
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

    let existing: OpbMortgageRecord[] = [];
    try {
      existing = await this.fetchOpbMortgages(effectiveUser, {
        forceRefresh: true,
        includeMetadata: false,
      });
    } catch {
      existing = [];
    }
    return findMortgageDuplicate(candidate, existing, excludeId);
  },

  async insertOpbMortgage(
    payload: Record<string, any>,
    userProfile?: any
  ): Promise<{
    success: boolean;
    data?: OpbMortgageRecord;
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
        'Permission Denied: Only Super Admin or Esther Jean is permitted to create Opportunity Bank mortgage records.';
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

    const validation = validateOpbRequiredFields(payload);
    if (validation.errors.length > 0) {
      return { success: false, error: validation.errors.join(' ') };
    }

    const amountPaid = toNum(payload?.amount_paid);
    const totalDisbursements =
      payload?.total_disbursements !== undefined
        ? toNum(payload.total_disbursements)
        : toNum(payload?.stamp_duty) +
          toNum(payload?.extra_copies) +
          toNum(payload?.registration_fee) +
          toNum(payload?.other_fees) +
          toNum(payload?.bank_charges) +
          toNum(payload?.transport);
    const legalFees = toNum(payload?.legal_fees);
    const vat18 =
      payload?.vat_18 !== undefined ? toNum(payload.vat_18) : Math.round(legalFees * 0.18);
    const grandTotal =
      payload?.grand_total !== undefined
        ? toNum(payload.grand_total)
        : totalDisbursements + legalFees + vat18;

    const derivedPeriod = derivePeriodFromInstructionDate(
      payload?.date_of_instruction ?? payload?.date_of_instructions ?? payload?.instruction_date,
      payload?.date_of_receipt,
      payload?.month_sheet,
      payload?.record_year
    );

    const canonicalBankBranch = canonicalizeBankBranch(
      payload?.bank_branch_station,
      readSavedOpbBankBranches()
    );

    const prepared: Record<string, any> = {
      ...payload,
      bank_name: OPB_BANK_NAME,
      client_bank_name: OPB_BANK_NAME,
      bank_branch_station: canonicalBankBranch,
      prn: validation.prn,
      borrower_name: validation.borrower_name,
      type_of_mortgage: normalizeOpbTypeOfMortgage(payload?.type_of_mortgage),
      amount_paid: amountPaid,
      status_of_payment: normalizeOpbPaymentStatus(
        payload?.status_of_payment ?? payload?.payment_status,
        amountPaid,
        grandTotal,
        payload?.date_of_payment
      ),
      prn_status: resolveEffectivePrnStatus(
        validation.prn,
        extractExplicitRecordPrnStatus(payload)
      ),
      branch_id: targetBranchMeta.id,
      branch_name: rawBranchName || targetBranchMeta.name,
      firm_branch_station: rawBranchName || targetBranchMeta.name,
      month_sheet: derivedPeriod.month_sheet,
      record_year: derivedPeriod.record_year || new Date().getFullYear(),
      created_at: payload?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const duplicateMatch = await this.checkOpbDuplicate(prepared, effectiveUser, null);
    if (duplicateMatch) {
      const msg = formatMortgageDuplicateMessage(duplicateMatch, 'Opportunity Bank (OPB)');
      return {
        success: false,
        isDuplicate: true,
        duplicateMatch,
        error: msg,
      };
    }

    let savedRecord: OpbMortgageRecord | null = null;
    let cloudSaved = false;
    let localSaved = false;
    let cloudError: string | undefined;

    // 1. Direct write to PocketBase `opb_mortgages`
    const pbRes = await safeOpbPbMutation('create', buildOpbPbPayload(prepared));
    if (pbRes.data?.id) {
      savedRecord = normalizeOpbRecord({ ...prepared, ...pbRes.data });
      cloudSaved = true;
    } else if (pbRes.error) {
      cloudError = pbRes.error.message;
    }

    const stableId =
      savedRecord?.id ||
      String(prepared.id || '') ||
      `opb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const serverBody = normalizeOpbRecord({
      ...prepared,
      ...(savedRecord || {}),
      id: stableId,
    });

    // 2. Persist to `/api/opb-mortgages` (`firm_database.json` -> `opb_mortgages` + server PB sync)
    try {
      const authHeaders = await buildOpbAuthHeaders(effectiveUser);
      const res = await fetch(OPB_MORTGAGES_API_BASE, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ ...serverBody, _clientCloudSaved: cloudSaved }),
      });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.data) {
        savedRecord =
          json.cloudSaved || !savedRecord ? normalizeOpbRecord(json.data) : savedRecord;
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
          error: json?.error || `Server rejected Opportunity Bank record (HTTP ${res.status}).`,
        };
      } else if (json?.error && !cloudError) {
        cloudError = json.error;
      }
    } catch {
      // Optional local server unavailable
    }

    if (cloudSaved || localSaved) {
      const finalRec = savedRecord || serverBody;
      upsertLocalOpbMortgage(finalRec);
      if (finalRec.bank_branch_station) {
        rememberOpbBankBranches([finalRec.bank_branch_station]);
      }
      invalidateOpbMortgageCache();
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
      error: cloudError || 'Failed to save Opportunity Bank mortgage record.',
    };
  },

  async updateOpbMortgage(
    id: string,
    updates: Record<string, any>,
    userProfile?: any,
    existingRecord?: any
  ): Promise<{
    success: boolean;
    data?: OpbMortgageRecord;
    error?: string;
    isDuplicate?: boolean;
    duplicateMatch?: MortgageDuplicateMatch;
    cloudSaved?: boolean;
    cloudError?: string;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    if (!canModifyFtbOrOpbMortgages(effectiveUser)) {
      const msg =
        'View-Only Access: Only Super Admin or Esther Jean is permitted to edit Opportunity Bank mortgage records.';
      showCleanMessage(msg, 'warning');
      return { success: false, error: msg };
    }
    const cachedRecord =
      existingRecord || readLocalOpbMortgages().find((item) => String(item.id) === String(id));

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
        readSavedOpbBankBranches()
      );
    }
    const previousPrn = normalizeOpbPrnString(cachedRecord?.prn ?? '');
    if ('prn' in normalizedUpdates) {
      normalizedUpdates.prn = normalizeOpbPrnString(normalizedUpdates.prn);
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
    if ('comments' in normalizedUpdates) {
      const nextComments = String(normalizedUpdates.comments ?? '').trim();
      normalizedUpdates.comments = nextComments;
      normalizedUpdates.remarks = nextComments;
      normalizedUpdates.comments_remarks = nextComments;
      normalizedUpdates.notes = nextComments;
      const existingMeta = parseMetaObj(cachedRecord?.metadata);
      normalizedUpdates.metadata = {
        ...existingMeta,
        ...parseMetaObj(normalizedUpdates.metadata),
        comments: nextComments,
        remarks: nextComments,
        comments_remarks: nextComments,
        notes: nextComments,
      };
      if (cachedRecord?.bank_specific_data) {
        const existingBsd = parseMetaObj(cachedRecord.bank_specific_data);
        normalizedUpdates.bank_specific_data = {
          ...existingBsd,
          comments: nextComments,
          remarks: nextComments,
          notes: nextComments,
        };
      }
    }

    const mergedMeta = {
      ...parseMetaObj(cachedRecord?.metadata),
      ...parseMetaObj(normalizedUpdates.metadata),
    };
    const merged = normalizeOpbRecord({
      ...(cachedRecord || {}),
      ...normalizedUpdates,
      metadata: mergedMeta,
      id,
      bank_name: OPB_BANK_NAME,
      client_bank_name: OPB_BANK_NAME,
      updated_at: new Date().toISOString(),
    });
    if (merged.bank_branch_station) {
      rememberOpbBankBranches([merged.bank_branch_station]);
    }

    const validation = validateOpbRequiredFields(merged);
    if (validation.errors.length > 0) {
      return { success: false, error: validation.errors.join(' ') };
    }

    const duplicateMatch = await this.checkOpbDuplicate(merged, effectiveUser, id);
    if (duplicateMatch) {
      const msg = formatMortgageDuplicateMessage(duplicateMatch, 'Opportunity Bank (OPB)');
      return {
        success: false,
        isDuplicate: true,
        duplicateMatch,
        error: msg,
      };
    }

    let updatedRecord: OpbMortgageRecord | null = null;
    let cloudSaved = false;
    let cloudError: string | undefined;

    if (isValidPbId(id)) {
      const pbRes = await safeOpbPbMutation('update', buildOpbPbPayload(merged), id);
      if (pbRes.data?.id) {
        updatedRecord = normalizeOpbRecord({ ...merged, ...pbRes.data });
        cloudSaved = true;
      } else if (pbRes.error) {
        cloudError = pbRes.error.message;
      }
    } else {
      const pbRes = await safeOpbPbMutation('create', buildOpbPbPayload(merged));
      if (pbRes.data?.id) {
        updatedRecord = normalizeOpbRecord({ ...merged, ...pbRes.data });
        cloudSaved = true;
      } else if (pbRes.error) {
        cloudError = pbRes.error.message;
      }
    }

    let localServerSaved = false;
    try {
      const authHeaders = await buildOpbAuthHeaders(effectiveUser);
      const serverSyncPayload = updatedRecord || merged;
      const res = await fetch(`${OPB_MORTGAGES_API_BASE}/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ ...serverSyncPayload, _clientCloudSaved: cloudSaved }),
      });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.data) {
        updatedRecord = json.cloudSaved || !updatedRecord ? normalizeOpbRecord(json.data) : updatedRecord;
        localServerSaved = true;
        if (json.cloudSaved) {
          cloudSaved = true;
          cloudError = undefined;
        } else if (json.cloudError && !cloudError) {
          cloudError = json.cloudError;
        }
      } else if (res.status === 404 && cloudSaved) {
        const postRes = await fetch(OPB_MORTGAGES_API_BASE, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ ...serverSyncPayload, _clientCloudSaved: cloudSaved }),
        });
        if (postRes.ok) {
          const postJson = await postRes.json().catch(() => null);
          updatedRecord = updatedRecord || (postJson?.data ? normalizeOpbRecord(postJson.data) : merged);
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
        error: cloudError || 'Failed to update Opportunity Bank mortgage record.',
      };
    }

    if (finalRec.id && String(finalRec.id) !== String(id)) {
      deleteLocalOpbMortgage(id);
    }
    upsertLocalOpbMortgage(finalRec);
    invalidateOpbMortgageCache();
    return {
      success: true,
      data: finalRec,
      cloudSaved,
      cloudError: cloudSaved ? undefined : cloudError,
    };
  },

  async deleteOpbMortgage(
    id: string,
    userProfile?: any,
    existingRecord?: any
  ): Promise<boolean> {
    const effectiveUser = getEffectiveUser(userProfile);
    if (!canModifyFtbOrOpbMortgages(effectiveUser)) {
      showCleanMessage(
        'View-Only Access: Only Super Admin or Esther Jean is permitted to delete Opportunity Bank mortgage records.',
        'warning'
      );
      return false;
    }

    if (isValidPbId(id)) {
      try {
        await pb.collection(OPB_MORTGAGES_COLLECTION).delete(id);
        missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
        clearCollectionMissing(OPB_MORTGAGES_COLLECTION);
      } catch (err: any) {
        if (isMissingCollectionError(err)) {
          missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
        }
      }
    }

    deleteLocalOpbMortgage(id);
    invalidateOpbMortgageCache();

    try {
      const authHeaders = await buildOpbAuthHeaders(effectiveUser);
      await fetch(`${OPB_MORTGAGES_API_BASE}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
    } catch {
      // ignore offline server delete error
    }
    return true;
  },

  async importOpbMortgages(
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
        'Permission Denied: Only Super Admin or Esther Jean is permitted to import Opportunity Bank mortgage records.';
      showCleanMessage(msg, 'warning');
      return { success: false, count: 0, error: msg };
    }
    if (!Array.isArray(records) || records.length === 0) {
      return { success: false, count: 0, error: 'No records provided for Opportunity Bank import.' };
    }

    const expandedRecords: any[] = [];
    for (let i = 0; i < records.length; i += 1) {
      const raw = records[i] || {};
      const rowIndex = Number(raw._rowIndex || i + 1);
      const rawPrnVal = raw.prn ?? raw.PRN ?? raw.mortgage_no ?? raw.rim_no ?? '';
      const rescuedPaymentStatus =
        !String(raw.status_of_payment ?? raw.payment_status ?? '').trim() &&
        isPaymentStatusValue(rawPrnVal)
          ? String(rawPrnVal).trim()
          : undefined;
      const shouldSplit = raw._splitSlashPrns !== false;
      const prnParts = shouldSplit ? splitOpbPrns(rawPrnVal) : [];
      if (shouldSplit && prnParts.length > 1) {
        prnParts.forEach((singlePrn, partIdx) => {
          expandedRecords.push({
            ...raw,
            prn: singlePrn,
            ...(rescuedPaymentStatus ? { status_of_payment: rescuedPaymentStatus } : {}),
            _rowIndex: rowIndex,
            _splitPart: raw._splitPart ?? partIdx + 1,
            _splitTotal: raw._splitTotal ?? prnParts.length,
            _alreadySplitPrn: true,
          });
        });
      } else {
        expandedRecords.push({
          ...raw,
          prn: normalizeOpbPrnString(rawPrnVal),
          ...(rescuedPaymentStatus ? { status_of_payment: rescuedPaymentStatus } : {}),
          _rowIndex: rowIndex,
        });
      }
    }

    const userBranchMeta = resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName);
    let existingRegisterRecords: OpbMortgageRecord[] = [];
    try {
      existingRegisterRecords = await this.fetchOpbMortgages(effectiveUser, { forceRefresh: true });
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
        onProgress(`Syncing Opportunity Bank row ${i + 1} of ${expandedRecords.length} to opb_mortgages...`);
      }
      const resolvedPrn = normalizeOpbPrnString(raw.prn ?? raw.PRN ?? raw.mortgage_no ?? raw.rim_no ?? '');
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
      const amountPaid = toNum(raw.amount_paid);
      const grandTotal = toNum(raw.grand_total);
      const canonicalRowBankBranch = canonicalizeBankBranch(
        raw.bank_branch_station,
        readSavedOpbBankBranches()
      );
      if (canonicalRowBankBranch) {
        rememberOpbBankBranches([canonicalRowBankBranch]);
      }
      const prepared = {
        ...raw,
        bank_name: OPB_BANK_NAME,
        client_bank_name: OPB_BANK_NAME,
        bank_branch_station: canonicalRowBankBranch,
        prn: resolvedPrn,
        borrower_name: resolvedBorrower,
        type_of_mortgage: normalizeOpbTypeOfMortgage(raw.type_of_mortgage),
        amount_paid: amountPaid,
        status_of_payment: normalizeOpbPaymentStatus(
          raw.status_of_payment ?? raw.payment_status ?? raw.status,
          amountPaid,
          grandTotal,
          raw.date_of_payment
        ),
        prn_status: resolveEffectivePrnStatus(
          resolvedPrn,
          extractExplicitRecordPrnStatus(raw)
        ),
        date_of_instruction: resolvedDateInstruction,
        date_of_receipt: String(raw.date_of_receipt ?? resolvedDateInstruction).trim(),
        branch_id: String(raw.branch_id || userBranchMeta.id).trim(),
        branch_name: resolvedBranchName,
        firm_branch_station: String(raw.firm_branch_station || resolvedBranchName).trim(),
        month_sheet: derivedRowPeriod.month_sheet,
        record_year: derivedRowPeriod.record_year || new Date().getFullYear(),
      };
      const rowValidation = validateOpbRequiredFields(prepared);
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
        const existingRec = dupMatch.matchedRecord as OpbMortgageRecord;
        const existingId = String(existingRec?.id || '').trim();
        if (existingId && handledRegisterIds.has(existingId)) {
          skippedDuplicates.push({
            rowIndex,
            clientName: resolvedBorrower || `Row ${rowIndex}`,
            reason: `Duplicate row in uploaded spreadsheet targeting existing record (${existingRec.borrower_name || resolvedBorrower}).`,
          });
          continue;
        }

        const mergeRes = mergeMissingMortgageFields(existingRec, prepared, { bank: 'opb' });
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
        const mergedRecord = normalizeOpbRecord({
          ...mergeRes.mergedRecord,
          id: existingId,
          bank_name: OPB_BANK_NAME,
          client_bank_name: OPB_BANK_NAME,
          updated_at: new Date().toISOString(),
        });
        if (mergedRecord.bank_branch_station) {
          rememberOpbBankBranches([mergedRecord.bank_branch_station]);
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
          ? await safeOpbPbMutation('update', buildOpbPbPayload(mergedRecord), existingId)
          : await safeOpbPbMutation('create', buildOpbPbPayload(mergedRecord));
        if (pbRes.data?.id) {
          directSavedCount += 1;
          batchPayloads.push({
            ...normalizeOpbRecord({ ...mergedRecord, ...pbRes.data }),
            _clientCloudSaved: true,
            _importAction: 'update',
            _filledFields: mergeRes.filledFieldLabels,
            _rowIndex: rowIndex,
          });
        } else {
          const errMsg = pbRes.error?.message || 'Failed to update missing fields in opb_mortgages.';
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
      const pbRes = await safeOpbPbMutation('create', buildOpbPbPayload(prepared));
      if (pbRes.data?.id) {
        directSavedCount += 1;
        batchPayloads.push({
          ...normalizeOpbRecord({ ...prepared, ...pbRes.data }),
          _clientCloudSaved: true,
          _importAction: 'create',
          _rowIndex: rowIndex,
        });
      } else {
        const errMsg = pbRes.error?.message || 'Failed to write row to opb_mortgages.';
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
    let persistedRecords: OpbMortgageRecord[] = batchPayloads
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
        }) => normalizeOpbRecord(clean)
      );

    if (batchPayloads.length > 0) {
      if (onProgress) {
        onProgress(`Mirroring ${batchPayloads.length} Opportunity Bank records to central server...`);
      }

      try {
        const authHeaders = await buildOpbAuthHeaders(effectiveUser);
        const res = await fetch(`${OPB_MORTGAGES_API_BASE}/batch`, {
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
            persistedRecords = json.records.map((r: any) => normalizeOpbRecord(r));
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
      upsertLocalOpbBatch(persistedRecords);
    }
    invalidateOpbMortgageCache();

    if (nonDuplicateAttempted === 0 && skippedDuplicates.length > 0) {
      const msg = `No changes needed: all ${skippedDuplicates.length} row(s) already exist in Opportunity Bank with no missing fields to fill (or are duplicates within the file).`;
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
      const msg = firstError || 'Failed to save Opportunity Bank records to opb_mortgages.';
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
  async updateOpbLifecycleStatus(
    id: string,
    action: 'settle' | 'reopen',
    payload: { settled_date?: string; settlement_ref?: string; reason?: string } = {},
    userProfile?: any,
    existingRecord?: OpbMortgageRecord | null
  ): Promise<{
    success: boolean;
    data?: OpbMortgageRecord;
    error?: string;
    cloudSaved?: boolean;
    cloudError?: string;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    if (action === 'settle' && !canMarkMortgageSettled(effectiveUser)) {
      const msg =
        'Permission Denied: You are not authorized to mark Opportunity Bank mortgage files as Settled.';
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
      const authHeaders = await buildOpbAuthHeaders(effectiveUser);
      const res = await fetch(`${OPB_MORTGAGES_API_BASE}/${encodeURIComponent(id)}/lifecycle`, {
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
        const updated = normalizeOpbRecord(json.data);
        upsertLocalOpbMortgage(updated);
        invalidateOpbMortgageCache();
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
      (await this.fetchOpbMortgageById(id, effectiveUser)) ||
      existingRecord ||
      readLocalOpbMortgages().find((item) => String(item.id) === String(id));
    if (!baseRecord) {
      return { success: false, error: 'Opportunity Bank mortgage record not found.' };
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

    const updatedRec = normalizeOpbRecord({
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
      const pbRes = await safeOpbPbMutation('update', buildOpbPbPayload(updatedRec), id);
      if (pbRes.data?.id) {
        const finalRec = normalizeOpbRecord({
          ...updatedRec,
          ...pbRes.data,
          file_lifecycle_status: nextStatus,
          settled_date: updatedRec.settled_date,
          settlement_ref: updatedRec.settlement_ref,
          settled_by: updatedRec.settled_by,
          metadata: { ...parseMetaObj(pbRes.data?.metadata), ...updatedRec.metadata },
        });
        upsertLocalOpbMortgage(finalRec);
        invalidateOpbMortgageCache();
        return { success: true, data: finalRec, cloudSaved: true };
      }
      return {
        success: false,
        error: pbRes.error?.message || 'Unable to update settlement status in PocketBase.',
      };
    }

    return { success: false, error: 'Unable to update settlement status.' };
  },

  async markOpbMortgageSettled(
    id: string,
    payload: { settled_date?: string; settlement_ref?: string },
    userProfile?: any,
    existingRecord?: OpbMortgageRecord | null
  ) {
    return this.updateOpbLifecycleStatus(id, 'settle', payload, userProfile, existingRecord);
  },

  async reopenOpbMortgageToActive(
    id: string,
    reason?: string,
    userProfile?: any,
    existingRecord?: OpbMortgageRecord | null
  ) {
    return this.updateOpbLifecycleStatus(id, 'reopen', { reason }, userProfile, existingRecord);
  },
};

export default OpbMortgageService;
