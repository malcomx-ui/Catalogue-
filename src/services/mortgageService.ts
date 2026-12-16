import * as XLSX from 'xlsx';
import {
  pb,
  getPbAuthToken,
  isValidPocketBaseId,
  escapePbFilterValue,
  isMissingCollectionError,
  formatPocketBaseError,
  safePbGetFullList,
  safePbGetPage,
  cachedPbRequest,
  invalidatePbCache,
  markCollectionMissing,
} from '../lib/pocketbase';
import {
  getEffectiveUser,
  isUserAdmin,
  isStrictSuperAdmin,
  canUserModifyMortgage,
  canUserImportMortgages,
  hasBuiltInMortgageViewAccess,
  isBranchScopedMortgageViewer,
  doesMortgageRecordMatchAssignedBranch,
  isEstherJeanUser,
  resolveBranchMeta,
} from '../lib/supabase';
import {
  canUserAccessMortgageBank,
  isSuperAdminOnlyBank,
  isFinanceTrustBank,
  isOpportunityBank,
} from '../components/mortgages/banks/bankConfigs';
import { FtbMortgageService } from './ftbMortgageService';
import { OpbMortgageService } from './opbMortgageService';
import {
  hasCachedMortgageViewAccess,
  hasEffectiveMortgageBankAccess,
  getEffectiveVisibleBanksForUser,
} from './mortgageAccessService';
import { showCleanMessage } from '../utils/notification';

async function buildMortgageAuthHeaders(userProfile?: any): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getPbAuthToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const effective = getEffectiveUser(userProfile);
  if (effective?.id) headers['x-user-id'] = String(effective.id);
  if (effective?.email) headers['x-user-email'] = String(effective.email);
  const roleVal = effective?.roleId || effective?.role;
  if (roleVal) headers['x-user-role'] = String(roleVal);
  if (effective?.branchId) headers['x-user-branch-id'] = String(effective.branchId);
  return headers;
}

const missingPbMortgageCollections = new Set<string>(['mortgages']);
markCollectionMissing('mortgages');

const MORTGAGES_SNAPSHOT_KEY = 'mk_mortgages_snapshot_v1';

function invalidateMortgageCache(): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(MORTGAGES_SNAPSHOT_KEY);
    } catch {
      // ignore
    }
  }
  invalidatePbCache('mortgage');
  invalidatePbCache('pb:list:mortgage_cases');
  invalidatePbCache('pb:page:mortgage_cases');
  invalidatePbCache('pb:list:centenary_mortgage_cases');
  invalidatePbCache('pb:page:centenary_mortgage_cases');
}

function buildMortgageBranchFilter(branchId?: string, branchName?: string): string {
  const cleanId = String(branchId || '').trim();
  const lowerId = cleanId.toLowerCase();
  if (!cleanId || lowerId === 'all' || lowerId === 'all firm branches' || lowerId === '(all firm branches)') {
    return '';
  }
  const meta = resolveBranchMeta(cleanId, branchName);
  const resolvedId = meta.id || cleanId;
  const cityToken = String(meta.name || branchName || '')
    .replace(/regional office/gi, '')
    .replace(/\(head office\)/gi, '')
    .replace(/central/gi, '')
    .replace(/branch/gi, '')
    .trim();

  const clauses = [`branch_id="${escapePbFilterValue(resolvedId)}"`];
  if (cleanId !== resolvedId) {
    clauses.push(`branch_id="${escapePbFilterValue(cleanId)}"`);
  }
  if (cityToken && cityToken.length >= 3) {
    const safeCity = escapePbFilterValue(cityToken);
    clauses.push(
      `branch_name~"${safeCity}"`,
      `bank_branch~"${safeCity}"`,
      `branch~"${safeCity}"`
    );
  }
  return `(${clauses.join(' || ')})`;
}

export interface BankSummary {
  bank_name: string;
  file_count: number;
  total_loan: number;
}

export const DEFAULT_BANKS = [
  'Centenary Bank',
  'Finance Trust',
  'Rushere SACCO',
  'Opportunity Bank',
  'I&M Bank',
  'Bank of Baroda',
  'KCB',
];

export const getVisibleBanksForUser = (userProfile?: any): string[] => {
  const effectiveUser = getEffectiveUser(userProfile);
  return getEffectiveVisibleBanksForUser(effectiveUser);
};

export const isCentenaryBankName = (bank?: string | null): boolean =>
  String(bank || '').trim().toLowerCase() === 'centenary bank';

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export const MORTGAGE_STATUS_OPTIONS = [
  'Active',
  'Processing',
  'Pending',
  'Pending Valuation',
  'Under Preparation',
  'Sent for Registration',
  'Registered',
  'Completed',
  'Pending Release',
  'Discharged',
  'On Hold',
] as const;

/**
 * Normalizes raw or combined mortgage status values (e.g. "Active / Processing",
 * "Completed / Cleared", "Released / Discharged") into a single clean status token.
 */
export const normalizeMortgageStatus = (rawStatus?: any, hasDateOfReturn?: boolean): string => {
  const trimmed = String(rawStatus ?? '').trim();
  if (!trimmed) {
    return hasDateOfReturn ? 'Completed' : 'Active';
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'active / processing' || lower === 'active/processing' || lower === 'active') {
    return 'Active';
  }
  if (lower === 'processing' || lower === 'in progress' || lower === 'in_progress') {
    return 'Processing';
  }
  if (lower === 'completed / cleared' || lower === 'completed/cleared' || lower === 'completed' || lower === 'cleared') {
    return 'Completed';
  }
  if (
    lower === 'released / discharged' ||
    lower === 'released/discharged' ||
    lower === 'discharged' ||
    lower === 'released'
  ) {
    return 'Discharged';
  }
  if (lower === 'pending') return 'Pending';
  if (lower === 'pending valuation' || lower === 'pending_valuation') return 'Pending Valuation';
  if (lower === 'under preparation' || lower === 'under_preparation') return 'Under Preparation';
  if (lower === 'sent for registration' || lower === 'sent_for_registration') return 'Sent for Registration';
  if (lower === 'registered' || lower === 'registered (custody safe)') return 'Registered';
  if (lower === 'pending release' || lower === 'pending_release') return 'Pending Release';
  if (lower === 'on hold' || lower === 'on_hold') return 'On Hold';
  if (lower === 'closed') return 'Completed';

  if (trimmed.includes('/')) {
    const firstPart = trimmed
      .split('/')
      .map((part) => part.trim())
      .find(Boolean);
    if (firstPart) {
      return normalizeMortgageStatus(firstPart, hasDateOfReturn);
    }
  }
  return trimmed;
};

/**
 * Resolves the canonical trimmed borrower_name from any supported mortgage payload alias.
 */
export const resolveBorrowerName = (r: any): string =>
  String(
    r?.borrower_name ??
      r?.borrowerName ??
      r?.client_name ??
      r?.clientName ??
      r?.mortgagor_name ??
      r?.mortgagorName ??
      r?.name ??
      ''
  ).trim();

/**
 * Resolves the canonical trimmed mortgage_no from any supported mortgage reference / RIM alias.
 */
export const resolveMortgageNumber = (r: any): string =>
  String(
    r?.mortgage_no ??
      r?.mortgageNo ??
      r?.rim_no ??
      r?.rimNo ??
      r?.file_number ??
      r?.fileNumber ??
      r?.facility_reference ??
      r?.customer_cif ??
      r?.baroda_account_no ??
      r?.sanction_letter_ref ??
      r?.panel_instruction_no ??
      r?.kcb_customer_id ??
      r?.instrument_number ??
      r?.title_no ??
      ''
  ).trim();

/**
 * Validates required PocketBase `mortgage_cases` fields before submission or bulk import.
 */
export const validateMortgageRequiredFields = (r: any): {
  borrower_name: string;
  mortgage_no: string;
  errors: string[];
  fieldErrors: { borrower_name?: string; mortgage_no?: string };
} => {
  const borrower_name = resolveBorrowerName(r);
  const mortgage_no = resolveMortgageNumber(r);
  const errors: string[] = [];
  const fieldErrors: { borrower_name?: string; mortgage_no?: string } = {};

  if (!borrower_name) {
    fieldErrors.borrower_name = 'Borrower / Client Name is required.';
    errors.push('borrower_name: Cannot be blank.');
  }
  if (!mortgage_no) {
    fieldErrors.mortgage_no = 'Mortgage / RIM No. is required.';
    errors.push('mortgage_no: Cannot be blank.');
  }
  return { borrower_name, mortgage_no, errors, fieldErrors };
};

const buildStatusFallbackQueue = (requestedStatus?: string): string[] => {
  const normalized = normalizeMortgageStatus(requestedStatus);
  const lower = normalized.toLowerCase();
  let preferred: string[] = [];
  if (lower === 'completed' || lower === 'cleared' || lower === 'closed') {
    preferred = ['Completed', 'completed', 'Cleared', 'cleared', 'Closed', 'closed', 'Registered', 'registered', 'Active', 'active'];
  } else if (lower === 'discharged' || lower === 'released') {
    preferred = ['Discharged', 'discharged', 'Released', 'released', 'Completed', 'completed', 'Closed', 'closed', 'Active', 'active'];
  } else if (lower.includes('pending')) {
    preferred = ['Pending', 'pending', 'Processing', 'processing', 'In Progress', 'in_progress', 'Active', 'active'];
  } else if (lower === 'on hold') {
    preferred = ['On Hold', 'on_hold', 'Pending', 'pending', 'Active', 'active'];
  } else if (lower === 'registered') {
    preferred = ['Registered', 'registered', 'Completed', 'completed', 'Active', 'active'];
  } else if (lower === 'processing' || lower === 'under preparation' || lower === 'sent for registration') {
    preferred = ['Processing', 'processing', 'In Progress', 'in_progress', 'Active', 'active', 'Pending', 'pending'];
  } else {
    preferred = ['Active', 'active', 'Processing', 'processing', 'In Progress', 'in_progress', 'Pending', 'pending'];
  }

  const allDefaults = [
    'Active',
    'active',
    'Processing',
    'processing',
    'Pending',
    'pending',
    'In Progress',
    'in_progress',
    'Registered',
    'registered',
    'Completed',
    'completed',
    'Discharged',
    'discharged',
    'On Hold',
    'on_hold',
    'Closed',
    'closed',
  ];

  const seen = new Set<string>();
  const initialLower = String(requestedStatus || '').trim();
  const queue: string[] = [];
  for (const candidate of [...preferred, ...allDefaults]) {
    if (candidate === initialLower) continue;
    if (!seen.has(candidate)) {
      seen.add(candidate);
      queue.push(candidate);
    }
  }
  return queue;
};

const LOCAL_MORTGAGES_KEY = 'mk_mortgages_local_v1';

const readLocalMortgages = (): any[] => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(LOCAL_MORTGAGES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeLocalMortgages = (records: any[]): void => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(LOCAL_MORTGAGES_KEY, JSON.stringify(records));
  } catch (e) {
    console.warn('[MortgageService] localStorage write notice:', e);
  }
};

const upsertLocalMortgage = (record: any): any => {
  const list = readLocalMortgages();
  const id = String(record.id || `mort-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  const enriched = {
    ...record,
    id,
    created_at: record.created_at || new Date().toISOString(),
  };
  const idx = list.findIndex((item) => String(item.id) === id);
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...enriched };
  } else {
    list.unshift(enriched);
  }
  writeLocalMortgages(list);
  return enriched;
};

const upsertLocalMortgagesBatch = (records: any[]): any[] => {
  const list = readLocalMortgages();
  const existingMap = new Map<string, number>();
  list.forEach((item, idx) => {
    if (item.id) existingMap.set(String(item.id), idx);
  });

  const saved: any[] = [];
  for (let i = records.length - 1; i >= 0; i--) {
    const rec = records[i];
    const id = String(rec.id || `mort-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`);
    const enriched = {
      ...rec,
      id,
      created_at: rec.created_at || new Date().toISOString(),
    };
    const existingIdx = existingMap.get(id);
    if (existingIdx !== undefined) {
      list[existingIdx] = { ...list[existingIdx], ...enriched };
    } else {
      list.unshift(enriched);
      existingMap.set(id, 0);
    }
    saved.unshift(enriched);
  }

  writeLocalMortgages(list);
  return saved;
};

const deleteLocalMortgage = (id: string): void => {
  const list = readLocalMortgages();
  const filtered = list.filter((item) => String(item.id) !== String(id));
  writeLocalMortgages(filtered);
};

const cleanFloat = (val: any): number => {
  if (val === null || val === undefined || val === '') return 0.0;
  if (typeof val === 'number') return isNaN(val) ? 0.0 : val;
  const cleaned = String(val).replace(/,/g, '').trim();
  const parsed = parseFloat(cleaned);
  return isNaN(parsed) ? 0.0 : parsed;
};

const parseExcelDate = (val: any): string | null => {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') {
    try {
      const parsed = XLSX.SSF.parse_date_code(val);
      if (parsed && parsed.y && parsed.m && parsed.d) {
        const y = String(parsed.y).padStart(4, '0');
        const m = String(parsed.m).padStart(2, '0');
        const d = String(parsed.d).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
    } catch {
      return null;
    }
  }
  if (val instanceof Date && !isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  const str = String(val).trim();
  if (!str) return null;
  // Handle DD/MM/YYYY or DD-MM-YYYY
  const dmy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (dmy) {
    const day = dmy[1].padStart(2, '0');
    const month = dmy[2].padStart(2, '0');
    const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    return `${year}-${month}-${day}`;
  }
  // Handle YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  const parsedDate = new Date(str);
  if (!isNaN(parsedDate.getTime())) {
    return parsedDate.toISOString().slice(0, 10);
  }
  return null;
};

const normalizeHeader = (h: any): string =>
  h === null || h === undefined
    ? ''
    : String(h)
        .replace(/[\r\n]+/g, ' ')
        .replace(/[.:]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

const extractRecordsFromWorkbook = (
  workbook: XLSX.WorkBook,
  options: {
    bankName: string;
    monthSheet: string;
    recordYear: number;
    sheetSelection?: string;
    firmBranchStation?: string;
    branchId?: string;
  }
): any[] => {
  const allRecords: any[] = [];
  const targetSheets =
    options.sheetSelection && options.sheetSelection !== 'ALL'
      ? workbook.SheetNames.filter((s) => s === options.sheetSelection)
      : workbook.SheetNames;

  targetSheets.forEach((sheetName) => {
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) return;
    const jsonSheet: any[][] = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
    if (!jsonSheet || jsonSheet.length < 2) return;

    // Detect header row among first 20 rows
    let headerRowIndex = jsonSheet.length > 2 ? 1 : 0;
    const nameKeys = [
      'name',
      'client',
      'client name',
      'client_name',
      'clients name',
      "client's name",
      'name of client',
      'borrower',
      'borrower name',
      'borrower_name',
      'borrowers',
      'mortgagor',
      'mortgagor name',
      'mortgagor_name',
      'customer',
      'customer name',
      'applicant',
      'applicant name',
    ];
    for (let r = 0; r < Math.min(20, jsonSheet.length); r++) {
      const rowVals = (jsonSheet[r] || []).map((c: any) => normalizeHeader(c));
      if (rowVals.some((cell) => nameKeys.includes(cell) || (cell.includes('client') && cell.includes('name')))) {
        headerRowIndex = r;
        break;
      }
    }

    const lowerHeaders = (jsonSheet[headerRowIndex] || []).map((h: any) => normalizeHeader(h));

    for (let i = headerRowIndex + 1; i < jsonSheet.length; i++) {
      const row = jsonSheet[i];
      if (!row || row.length === 0) continue;
      const hasAnyCellContent = row.some((cell: any) => cell !== undefined && cell !== null && String(cell).trim() !== '');
      if (!hasAnyCellContent) continue;

      const getVal = (exactCandidates: string[], partialKeywords: string[] = []) => {
        for (const candidate of exactCandidates) {
          const target = normalizeHeader(candidate);
          const idx = lowerHeaders.indexOf(target);
          if (idx !== -1 && row[idx] !== undefined && row[idx] !== null && String(row[idx]).trim() !== '') {
            return row[idx];
          }
        }
        for (const kw of partialKeywords) {
          const idx = lowerHeaders.findIndex((h) => h && h.includes(kw));
          if (idx !== -1 && row[idx] !== undefined && row[idx] !== null && String(row[idx]).trim() !== '') {
            return row[idx];
          }
        }
        return null;
      };

      const rawName = getVal(
        [
          'Name',
          'Client Name',
          'client_name',
          "Client's Name",
          'Name of Client',
          'Borrower',
          'Borrower Name',
          'borrower_name',
          'Mortgagor',
          'Mortgagor Name',
          'mortgagor_name',
          'Customer Name',
          'Applicant',
          'Applicant Name',
        ],
        ['mortgagor', 'borrower', 'client name']
      );
      const clientName = rawName ? String(rawName).trim() : '';
      // Skip summary / total rows
      if (clientName && /^(total|grand total|sub ?total|totals)$/i.test(clientName)) continue;

      const bankBranchVal = getVal(
        [
          'Bank Branch Station',
          'Bank Branch',
          'Bank Handling Branch',
          'Branch',
          'Branch Station',
          'Client Branch',
          'Branch Location',
          'bank_branch_station',
          'bank_branch',
          'client_branch_location',
        ],
        ['bank branch', 'branch']
      );
      const firmBranchVal = getVal(
        ['Firm Branch Station', 'Firm Branch', 'MK Office', 'MK Branch', 'firm_branch_station', 'branch_name'],
        ['firm branch', 'mk office', 'mk branch']
      );
      const firmBranchIdVal = getVal(['branch_id', 'Firm Branch ID'], []);
      const prnVal = getVal(
        [
          'PRN',
          'PRN No',
          'PRN No.',
          'PRN Number',
          'PRN #',
          'prn',
          'Payment Reference',
          'Payment Reference Number',
          'Payment Ref',
        ],
        ['prn']
      );
      const rimVal =
        prnVal ||
        getVal(
          [
            'Mortgage No',
            'Mortgage No.',
            'mortgage_no',
            'Mortgage Number',
            'Mortgage Ref',
            'RIM NO',
            'RIM NO.',
            'RIM Number',
            'RIM #',
            'RIM',
            'rim_no',
            'File No',
            'File No.',
            'File Number',
            'file_number',
            'Loan No',
            'Loan Number',
            'Loan Ref',
            'Ref No',
            'Reference No',
            'Reference',
            'Facility Ref',
            'Facility Reference',
            'facility_reference',
            'Account No',
            'Account Number',
            'baroda_account_no',
            'Panel Instruction No',
            'panel_instruction_no',
            'CIF',
            'Customer CIF',
            'customer_cif',
            'KCB Customer ID',
            'kcb_customer_id',
          ],
          ['mortgage no', 'rim', 'file no', 'loan no', 'account no', 'cif']
        );
      const rawStatusVal = getVal(
        ['Status', 'File Status', 'Registration Status', 'Mortgage Status', 'status'],
        ['status']
      );
      const descVal = getVal(
        [
          'Property Description',
          'property_description',
          'Description',
          'Description of Property',
          'Property / Description',
          'Security Description',
          'Description of Security',
          'Title Description',
          'Title Particulars',
          'Particulars of Property',
          'Land Description',
          'Collateral',
          'Property',
          'Title',
          'Particulars',
        ],
        ['property', 'description', 'security', 'collateral', 'particular']
      );
      const dateInstruction = parseExcelDate(
        getVal(
          [
            'Date of Instruction',
            'Date of Instructions',
            'date_of_instruction',
            'date_of_instructions',
            'Instruction Date',
            'Instructions Date',
            'DOI',
          ],
          ['instruction']
        )
      );
      const dateReceipt =
        parseExcelDate(
          getVal(['Date of Receipt', 'date_of_receipt', 'Date Received', 'Receipt Date', 'Date'], ['receipt'])
        ) || dateInstruction;
      const datePayment = parseExcelDate(
        getVal(['Date of Payment', 'date_of_payment', 'Payment Date', 'Date Paid'], ['payment'])
      );
      const dateReturn = parseExcelDate(
        getVal(['Date of Return', 'date_of_return', 'Return Date', 'Date Returned'], ['return'])
      );

      const loanAmount = cleanFloat(
        getVal(['Loan amount', 'Loan Amount', 'loan_amount', 'Facility Amount', 'Principal', 'Amount'], ['loan'])
      );
      const stampDuty = cleanFloat(getVal(['Stamp Duty', 'stamp_duty'], ['stamp']));
      const extraCopies = cleanFloat(getVal(['Extra Copies', 'extra_copies'], ['extra cop']));
      const registration = cleanFloat(
        getVal(['Registration', 'registration', 'Registration Fee', 'Registration Fees', 'Reg Fee', 'registration_fee'], ['registrat'])
      );
      const other = cleanFloat(
        getVal(['Other', 'other', 'Other Fees', 'Other Disbursements', 'other_fees', 'other_disbursements', 'Sundry'], ['other'])
      );
      const bankCharges = cleanFloat(getVal(['Bank charges', 'Bank Charges', 'Bank Charge', 'bank_charges'], ['bank charge']));
      const transport = cleanFloat(getVal(['Transport', 'transport', 'Logistics'], ['transport']));
      const linkageFees = cleanFloat(getVal(['Linkage Fees', 'Linkage', 'linkage_fees'], ['linkage']));

      const rawTotalDisb = getVal(['Total Disbursements', 'total_disbursements', 'Total Disb'], ['total disbursement', 'total_disbursement']);
      const computedDisb = stampDuty + extraCopies + registration + other + bankCharges + transport + linkageFees;
      const totalDisbursements = rawTotalDisb !== null ? cleanFloat(rawTotalDisb) : computedDisb;

      const legalFees = cleanFloat(getVal(['Legal Fees', 'Legal Fee', 'legal_fees', 'Fees'], ['legal fee']));
      const rawVat = getVal(['VAT 18%', 'VAT (18%)', '18% VAT', 'VAT@18%', 'VAT', 'vat_18'], ['vat']);
      const vat18 = rawVat !== null ? cleanFloat(rawVat) : (legalFees > 0 ? Math.round(legalFees * 0.18) : 0);

      const rawGrandTotal = getVal(['Grand Total', 'grand_total', 'Total Bill', 'Total'], ['grand total']);
      const computedGrand = totalDisbursements + legalFees + vat18;
      const grandTotal = rawGrandTotal !== null ? cleanFloat(rawGrandTotal) : (computedGrand > 0 ? computedGrand : 0);

      const commentsVal = getVal(['Comments', 'Comment', 'comments', 'Remarks', 'Notes'], ['comment', 'remark', 'note']);

      const bankBranchStr = bankBranchVal ? String(bankBranchVal).trim() : '';
      const rawFirmBranchStr = firmBranchVal
        ? String(firmBranchVal).trim()
        : options.firmBranchStation
        ? String(options.firmBranchStation).trim()
        : '';
      const rawFirmBranchId = firmBranchIdVal
        ? String(firmBranchIdVal).trim()
        : options.branchId
        ? String(options.branchId).trim()
        : '';
      const firmBranchMeta =
        rawFirmBranchStr || rawFirmBranchId
          ? resolveBranchMeta(rawFirmBranchId || undefined, rawFirmBranchStr || undefined)
          : null;
      const descStr = descVal ? String(descVal).trim() : '';
      const prnStr = prnVal ? String(prnVal).trim() : '';
      const mortgageNoStr = rimVal ? String(rimVal).trim() : '';

      // Skip trailing total/subtotal/footer rows that lack a borrower name and reference number
      const rowTextJoined = row
        .map((c: any) => String(c ?? '').trim())
        .filter(Boolean)
        .join(' ');
      if (!clientName && !mortgageNoStr) {
        if (!descStr && !loanAmount && !grandTotal) continue;
        if (/\b(grand\s*total|sub\s*total|totals?)\b/i.test(rowTextJoined)) continue;
      }

      const normalizedStatus = normalizeMortgageStatus(rawStatusVal, Boolean(dateReturn));
      const validationErrors: string[] = [];
      if (!clientName) validationErrors.push('Missing Borrower / Client Name');
      if (!mortgageNoStr) validationErrors.push('Missing Mortgage / RIM No.');

      allRecords.push({
        bank_name: options.bankName,
        client_bank_name: options.bankName,
        record_year: options.recordYear,
        month_sheet: options.monthSheet,
        source_sheet: sheetName,
        date_of_instruction: dateInstruction || dateReceipt || null,
        date_of_receipt: dateReceipt || null,
        bank_branch_station: bankBranchStr,
        bank_branch: bankBranchStr,
        branch: bankBranchStr,
        client_branch_location: bankBranchStr,
        firm_branch_station: rawFirmBranchStr || firmBranchMeta?.name || '',
        branch_name: rawFirmBranchStr || firmBranchMeta?.name || '',
        branch_id: firmBranchMeta?.id || rawFirmBranchId || '',
        client_name: clientName,
        borrower_name: clientName,
        mortgagor_name: clientName,
        name: clientName,
        prn: prnStr || mortgageNoStr,
        mortgage_no: mortgageNoStr,
        rim_no: mortgageNoStr,
        file_number: mortgageNoStr,
        property_description: descStr,
        description: descStr,
        loan_amount: loanAmount,
        stamp_duty: stampDuty,
        extra_copies: extraCopies,
        registration,
        registration_fee: registration,
        other,
        other_fees: other,
        other_disbursements: other,
        bank_charges: bankCharges,
        transport,
        linkage_fees: linkageFees,
        total_disbursements: totalDisbursements,
        legal_fees: legalFees,
        vat_18: vat18,
        grand_total: grandTotal,
        date_of_payment: datePayment,
        date_of_return: dateReturn,
        comments: commentsVal ? String(commentsVal).trim() : '',
        status: normalizedStatus,
        department: 'Banking & Securities',
        _sourceRowNumber: i + 1,
        _validationErrors: validationErrors,
      });
    }
  });

  return allRecords;
};

const isValidRecordId = isValidPocketBaseId;

const buildBankSpecificData = (r: any): Record<string, any> => {
  const existingMeta =
    r?.bank_specific_data && typeof r.bank_specific_data === 'object' ? r.bank_specific_data : {};
  const fields: Record<string, any> = {
    ...existingMeta,
    // I&M Bank fields
    customer_cif: r.customer_cif ?? existingMeta.customer_cif,
    facility_reference: r.facility_reference ?? existingMeta.facility_reference,
    relationship_manager: r.relationship_manager ?? existingMeta.relationship_manager,
    security_type: r.security_type ?? existingMeta.security_type,
    title_type: r.title_type ?? existingMeta.title_type,
    forced_sale_value:
      r.forced_sale_value !== undefined ? Number(r.forced_sale_value) || 0 : existingMeta.forced_sale_value,
    search_fee: r.search_fee !== undefined ? Number(r.search_fee) || 0 : existingMeta.search_fee,
    valuation_fee: r.valuation_fee !== undefined ? Number(r.valuation_fee) || 0 : existingMeta.valuation_fee,
    date_instructed: r.date_instructed ?? existingMeta.date_instructed,
    date_sent_registration: r.date_sent_registration ?? existingMeta.date_sent_registration,
    date_registered: r.date_registered ?? existingMeta.date_registered,
    // Bank of Baroda fields
    baroda_account_no: r.baroda_account_no ?? existingMeta.baroda_account_no,
    scheme_code: r.scheme_code ?? existingMeta.scheme_code,
    sanction_letter_ref: r.sanction_letter_ref ?? existingMeta.sanction_letter_ref,
    sanction_date: r.sanction_date ?? existingMeta.sanction_date,
    security_nature: r.security_nature ?? existingMeta.security_nature,
    ura_prn: r.ura_prn ?? existingMeta.ura_prn,
    title_custody_status: r.title_custody_status ?? existingMeta.title_custody_status,
    baroda_branch_code: r.baroda_branch_code ?? existingMeta.baroda_branch_code,
    // KCB fields
    kcb_customer_id: r.kcb_customer_id ?? existingMeta.kcb_customer_id,
    panel_instruction_no: r.panel_instruction_no ?? existingMeta.panel_instruction_no,
    facility_type: r.facility_type ?? existingMeta.facility_type,
    perfection_stage: r.perfection_stage ?? existingMeta.perfection_stage,
    instrument_number: r.instrument_number ?? existingMeta.instrument_number,
    sla_target_date: r.sla_target_date ?? existingMeta.sla_target_date,
    turnaround_days:
      r.turnaround_days !== undefined && r.turnaround_days !== null && r.turnaround_days !== ''
        ? Number(r.turnaround_days)
        : existingMeta.turnaround_days,
    courier_fee: r.courier_fee !== undefined ? Number(r.courier_fee) || 0 : existingMeta.courier_fee,
  };

  Object.keys(fields).forEach((k) => {
    if (fields[k] === undefined || fields[k] === '') delete fields[k];
  });
  return fields;
};

/**
 * Normalizes a date-like value into a PocketBase-safe ISO date string (YYYY-MM-DD) or empty string.
 */
const normalizePbDateValue = (val: any): string => {
  if (!val) return '';
  const str = String(val).trim();
  if (!str) return '';
  const isoMatch = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return '';
};

/**
 * Builds a clean payload matching the live PocketBase `mortgage_cases` collection schema
 * (bank_name, client_bank_name, borrower_name, bank_branch, branch, branch_name, branch_id,
 * facility_amount, currency, instruction_date, title_no, stage, status, notes, metadata)
 * while storing the full register fields inside `metadata` so zero details are lost across devices.
 */
export const buildMortgageCasesRow = (r: any, options?: { includeId?: boolean }) => {
  const resolvedBankName = String(r.bank_name || r.client_bank_name || 'Centenary Bank').trim();
  const resolvedClientBankName = String(r.client_bank_name || r.bank_name || 'Centenary Bank').trim();
  const resolvedClientName = resolveBorrowerName(r);

  const bankBranchVal = String(
    r.bank_branch_station ??
      r.bankBranchStation ??
      r.bank_branch ??
      r.client_branch_location ??
      r.branch ??
      ''
  ).trim();
  const isCentenary = resolvedBankName.trim().toLowerCase() === 'centenary bank';
  const rawFirmBranchName = isCentenary
    ? ''
    : String(r.firm_branch_station ?? r.firmBranchStation ?? r.branch_name ?? r.branchName ?? '').trim();
  const rawFirmBranchId = isCentenary ? '' : String(r.branch_id ?? r.branchId ?? '').trim();
  const hasFirmBranch = Boolean(rawFirmBranchName || rawFirmBranchId);
  const firmMeta = hasFirmBranch
    ? resolveBranchMeta(rawFirmBranchId || undefined, rawFirmBranchName || undefined)
    : null;
  const resolvedFirmName = isCentenary ? '' : rawFirmBranchName || firmMeta?.name || '';
  const resolvedFirmId = isCentenary ? '' : firmMeta?.id || rawFirmBranchId || '';
  const bankSpecificData = buildBankSpecificData(r);
  const recordYear = r.record_year ? parseInt(String(r.record_year), 10) : new Date().getFullYear();
  const monthSheet = r.month_sheet || MONTHS[new Date().getMonth()];
  const dateOfReceipt = normalizePbDateValue(r.date_of_receipt || r.instruction_date) || new Date().toISOString().slice(0, 10);
  const statusVal = normalizeMortgageStatus(r.status, Boolean(r.date_of_return));
  const stageVal = String(r.stage || r.perfection_stage || statusVal).trim();
  const mortgageNo = resolveMortgageNumber(r);
  const rimNo = String(r.rim_no || mortgageNo || r.file_number || '').trim();
  const propertyDescription = String(r.property_description || r.description || r.property || '').trim();
  const titleNo = String(r.title_no || r.title_deed_no || mortgageNo || '').trim();
  const loanAmount = Number(r.loan_amount ?? r.facility_amount ?? 0) || 0;
  const stampDuty = Number(r.stamp_duty) || 0;
  const extraCopies = Number(r.extra_copies) || 0;
  const registrationFee = Number(r.registration_fee ?? r.registration ?? 0) || 0;
  const otherFees = Number(r.other_fees ?? r.other_disbursements ?? r.other ?? 0) || 0;
  const bankCharges = Number(r.bank_charges) || 0;
  const transportVal = Number(r.transport) || 0;
  const linkageFees = Number(r.linkage_fees) || 0;
  const searchFee = Number(r.search_fee) || 0;
  const valuationFee = Number(r.valuation_fee) || 0;
  const courierFee = Number(r.courier_fee) || 0;
  const totalDisbursements =
    Number(r.total_disbursements) ||
    stampDuty +
      extraCopies +
      registrationFee +
      otherFees +
      bankCharges +
      transportVal +
      linkageFees +
      searchFee +
      valuationFee +
      courierFee;
  const legalFees = Number(r.legal_fees) || 0;
  const vat18 = Number(r.vat_18 ?? r.vat ?? 0) || 0;
  const grandTotal = Number(r.grand_total) || totalDisbursements + legalFees + vat18;
  const commentsVal = String(r.comments || r.notes || '').trim();

  const existingMetadata =
    r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata)
      ? r.metadata
      : {};

  const fullMetadata: Record<string, any> = {
    ...existingMetadata,
    ...bankSpecificData,
    bank_name: resolvedBankName,
    client_bank_name: resolvedClientBankName,
    record_year: recordYear,
    month_sheet: monthSheet,
    source_sheet: r.source_sheet || 'Tracker Entry',
    date_of_receipt: dateOfReceipt,
    bank_branch_station: bankBranchVal,
    client_branch_location: bankBranchVal,
    firm_branch_station: resolvedFirmName,
    branch_name: resolvedFirmName,
    branch_id: resolvedFirmId,
    client_name: resolvedClientName,
    mortgagor_name: resolvedClientName,
    borrower_name: resolvedClientName,
    mortgage_no: mortgageNo,
    rim_no: rimNo,
    file_number: String(r.file_number || mortgageNo || rimNo).trim(),
    property_description: propertyDescription,
    description: propertyDescription,
    loan_amount: loanAmount,
    stamp_duty: stampDuty,
    extra_copies: extraCopies,
    registration_fee: registrationFee,
    registration: registrationFee,
    other_fees: otherFees,
    other_disbursements: otherFees,
    bank_charges: bankCharges,
    transport: transportVal,
    linkage_fees: linkageFees,
    search_fee: searchFee,
    valuation_fee: valuationFee,
    courier_fee: courierFee,
    total_disbursements: totalDisbursements,
    legal_fees: legalFees,
    vat_18: vat18,
    grand_total: grandTotal,
    date_of_payment: r.date_of_payment || null,
    date_of_return: r.date_of_return || null,
    date_instructed: r.date_instructed || null,
    date_sent_registration: r.date_sent_registration || null,
    date_registered: r.date_registered || null,
    comments: commentsVal,
    status: statusVal,
    stage: stageVal,
    department: r.department || 'Banking & Securities',
    assigned_lawyer_id: r.assigned_lawyer_id || null,
    assigned_lawyer_name: r.assigned_lawyer_name || '',
    transfer_reason: r.transfer_reason || '',
    bank_specific_data: Object.keys(bankSpecificData).length > 0 ? bankSpecificData : undefined,
  };

  Object.keys(fullMetadata).forEach((k) => {
    if (fullMetadata[k] === undefined) delete fullMetadata[k];
  });

  const row: Record<string, any> = {
    bank_name: resolvedBankName,
    client_bank_name: resolvedClientBankName,
    borrower_name: resolvedClientName,
    mortgage_no: mortgageNo,
    bank_branch: bankBranchVal,
    branch: bankBranchVal,
    branch_name: resolvedFirmName,
    branch_id: resolvedFirmId,
    facility_amount: loanAmount,
    currency: String(r.currency || 'UGX').trim() || 'UGX',
    instruction_date: dateOfReceipt ? `${dateOfReceipt} 00:00:00.000Z` : '',
    title_no: titleNo,
    stage: stageVal,
    status: statusVal,
    notes: commentsVal,
    metadata: fullMetadata,
  };

  if (options?.includeId && r.id && isValidRecordId(String(r.id))) {
    row.id = String(r.id);
  }

  return row;
};

/**
 * Builds a clean payload matching the `mortgages` collection fields.
 */
export const buildMortgagesRow = (r: any) => {
  const isValidLawyerId =
    typeof r.assigned_lawyer_id === 'string' && isValidRecordId(r.assigned_lawyer_id);

  const resolvedBankName = r.client_bank_name || r.bank_name || 'Centenary Bank';

  const bankBranchVal =
    r.bank_branch_station ??
    r.bankBranchStation ??
    r.bank_branch ??
    r.client_branch_location ??
    r.branch ??
    '';
  const rawFirmBranchName =
    r.firm_branch_station ?? r.firmBranchStation ?? r.branch_name ?? r.branchName ?? '';
  const rawFirmBranchId = r.branch_id ?? r.branchId ?? '';
  const hasFirmBranch = Boolean(rawFirmBranchName || rawFirmBranchId);
  const firmMeta = hasFirmBranch ? resolveBranchMeta(rawFirmBranchId || undefined, rawFirmBranchName || undefined) : null;
  const resolvedFirmName = rawFirmBranchName || firmMeta?.name || undefined;
  const resolvedFirmId = firmMeta?.id || rawFirmBranchId || undefined;
  const bankSpecificData = buildBankSpecificData(r);

  const row: Record<string, any> = {
    client_bank_name: resolvedBankName,
    record_year: r.record_year ? parseInt(String(r.record_year), 10) : new Date().getFullYear(),
    month_sheet: r.month_sheet || MONTHS[new Date().getMonth()],
    date_of_receipt: r.date_of_receipt || new Date().toISOString().slice(0, 10),
    bank_branch_station: bankBranchVal,
    firm_branch_station: resolvedFirmName,
    branch_name: resolvedFirmName,
    branch_id: resolvedFirmId,
    mortgagor_name: resolveBorrowerName(r),
    borrower_name: resolveBorrowerName(r),
    mortgage_no: resolveMortgageNumber(r),
    rim_no: resolveMortgageNumber(r),
    property_description: r.property_description || r.description || '',
    loan_amount: Number(r.loan_amount) || 0,
    stamp_duty: Number(r.stamp_duty) || 0,
    extra_copies: Number(r.extra_copies) || 0,
    registration_fee: Number(r.registration_fee ?? r.registration ?? 0),
    bank_charges: Number(r.bank_charges) || 0,
    transport: Number(r.transport) || 0,
    search_fee: Number(r.search_fee) || 0,
    valuation_fee: Number(r.valuation_fee) || 0,
    courier_fee: Number(r.courier_fee) || 0,
    other_disbursements: Number(r.other_disbursements ?? r.other_fees ?? r.other ?? 0),
    total_disbursements: Number(r.total_disbursements) || 0,
    legal_fees: Number(r.legal_fees) || 0,
    vat_18: Number(r.vat_18 ?? r.vat ?? 0),
    grand_total: Number(r.grand_total) || 0,
    date_of_payment: r.date_of_payment || null,
    date_of_return: r.date_of_return || null,
    date_instructed: r.date_instructed || null,
    date_sent_registration: r.date_sent_registration || null,
    date_registered: r.date_registered || null,
    comments: r.comments || '',
    status: normalizeMortgageStatus(r.status, Boolean(r.date_of_return)),
    department: r.department || 'Banking & Securities',
    assigned_lawyer_id: isValidLawyerId ? r.assigned_lawyer_id : null,
    bank_specific_data: Object.keys(bankSpecificData).length > 0 ? bankSpecificData : undefined,
    customer_cif: r.customer_cif || undefined,
    facility_reference: r.facility_reference || undefined,
    relationship_manager: r.relationship_manager || undefined,
    security_type: r.security_type || undefined,
    title_type: r.title_type || undefined,
    forced_sale_value: r.forced_sale_value !== undefined ? Number(r.forced_sale_value) || 0 : undefined,
    baroda_account_no: r.baroda_account_no || undefined,
    scheme_code: r.scheme_code || undefined,
    sanction_letter_ref: r.sanction_letter_ref || undefined,
    sanction_date: r.sanction_date || null,
    security_nature: r.security_nature || undefined,
    ura_prn: r.ura_prn || undefined,
    title_custody_status: r.title_custody_status || undefined,
    baroda_branch_code: r.baroda_branch_code || undefined,
    kcb_customer_id: r.kcb_customer_id || undefined,
    panel_instruction_no: r.panel_instruction_no || undefined,
    facility_type: r.facility_type || undefined,
    perfection_stage: r.perfection_stage || undefined,
    instrument_number: r.instrument_number || undefined,
    sla_target_date: r.sla_target_date || null,
    turnaround_days:
      r.turnaround_days !== undefined && r.turnaround_days !== null && r.turnaround_days !== ''
        ? Number(r.turnaround_days)
        : undefined,
  };

  if (r.id && isValidRecordId(String(r.id))) {
    row.id = r.id;
  }
  return row;
};

/**
 * Executes a single PocketBase create/update with schema-safe HTTP 400 field-pruning
 * so select/date/relation constraints never silently drop a valid mortgage row.
 */
async function pbWriteSingleMortgageRow(
  table: 'mortgage_cases' | 'mortgages',
  action: 'create' | 'update',
  body: Record<string, any>,
  recordId?: string
): Promise<{ record: any; strippedColumns: string[] }> {
  let attemptBody: Record<string, any> = { ...body };
  const strippedColumns: string[] = [];
  const statusFallbackQueue = buildStatusFallbackQueue(attemptBody.status);
  let statusFallbackIdx = 0;

  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      const saved =
        action === 'update' && recordId
          ? await pb.collection(table).update(recordId, attemptBody, { requestKey: null })
          : await pb.collection(table).create(attemptBody, { requestKey: null });
      return { record: saved, strippedColumns };
    } catch (err: any) {
      const status = Number(err?.status ?? err?.response?.code ?? 0);
      const dataErrors = err?.response?.data;
      if (status !== 400 || !dataErrors || typeof dataErrors !== 'object') {
        throw err;
      }
      const rejectedFields = Object.keys(dataErrors);
      if (rejectedFields.length === 0) {
        throw err;
      }
      let changed = false;
      const nextBody = { ...attemptBody };
      for (const field of rejectedFields) {
        if (field === 'status') {
          if (statusFallbackIdx < statusFallbackQueue.length) {
            nextBody.status = statusFallbackQueue[statusFallbackIdx++];
            changed = true;
          } else if ('status' in nextBody) {
            delete nextBody.status;
            if (!strippedColumns.includes('status')) strippedColumns.push('status');
            changed = true;
          }
        } else if (
          field === 'instruction_date' &&
          typeof nextBody.instruction_date === 'string' &&
          nextBody.instruction_date.includes('T')
        ) {
          nextBody.instruction_date = nextBody.instruction_date.replace('T', ' ');
          changed = true;
        } else if (
          field !== 'borrower_name' &&
          field !== 'mortgage_no' &&
          field !== 'metadata' &&
          field in nextBody
        ) {
          delete nextBody[field];
          if (!strippedColumns.includes(field)) strippedColumns.push(field);
          changed = true;
        }
      }
      if (!changed) throw err;
      attemptBody = nextBody;
    }
  }
  const finalSaved =
    action === 'update' && recordId
      ? await pb.collection(table).update(recordId, attemptBody, { requestKey: null })
      : await pb.collection(table).create(attemptBody, { requestKey: null });
  return { record: finalSaved, strippedColumns };
}

/**
 * Executes insert/upsert/update mutations against a PocketBase mortgage collection
 * with per-row tracking and schema-safe HTTP 400 field-pruning.
 */
async function safeMortgageTableMutation(
  table: 'mortgage_cases' | 'mortgages',
  operation: 'insert' | 'upsert' | 'update',
  payloadOrRows: Record<string, any> | Record<string, any>[],
  matchId?: string
): Promise<{
  data: any[] | null;
  error: any;
  strippedColumns: string[];
  succeededIndices: number[];
  failedRows: Array<{ index: number; error: string }>;
}> {
  if (missingPbMortgageCollections.has(table)) {
    return {
      data: null,
      error: { message: `Collection ${table} not found`, status: 404 },
      strippedColumns: [],
      succeededIndices: [],
      failedRows: [],
    };
  }

  const sanitizeObj = (obj: Record<string, any>) => {
    const copy: Record<string, any> = { ...obj };
    Object.keys(copy).forEach((k) => {
      if (copy[k] === undefined) delete copy[k];
    });
    return copy;
  };

  const rows = Array.isArray(payloadOrRows)
    ? payloadOrRows.map(sanitizeObj)
    : [sanitizeObj(payloadOrRows)];

  const results: any[] = [];
  const succeededIndices: number[] = [];
  const failedRows: Array<{ index: number; error: string }> = [];
  const strippedColumnsSet = new Set<string>();
  let lastError: any = null;

  for (let rowIdx = 0; rowIdx < rows.length; rowIdx += 1) {
    const row = rows[rowIdx];
    try {
      let writeOutcome: { record: any; strippedColumns: string[] };
      if (operation === 'update' && matchId) {
        const updateBody = { ...row };
        delete updateBody.id;
        writeOutcome = await pbWriteSingleMortgageRow(table, 'update', updateBody, matchId);
      } else if (operation === 'upsert' && row.id && isValidRecordId(String(row.id))) {
        const targetId = String(row.id);
        const updateBody = { ...row };
        delete updateBody.id;
        try {
          writeOutcome = await pbWriteSingleMortgageRow(table, 'update', updateBody, targetId);
        } catch (updErr: any) {
          if (Number(updErr?.status) === 404 && !isMissingCollectionError(updErr)) {
            writeOutcome = await pbWriteSingleMortgageRow(table, 'create', updateBody);
          } else {
            throw updErr;
          }
        }
      } else {
        const insertBody = { ...row };
        if (!insertBody.id || !isValidRecordId(String(insertBody.id))) {
          delete insertBody.id;
        }
        writeOutcome = await pbWriteSingleMortgageRow(table, 'create', insertBody);
      }
      writeOutcome.strippedColumns.forEach((col) => strippedColumnsSet.add(col));
      results.push(writeOutcome.record);
      succeededIndices.push(rowIdx);
    } catch (err: any) {
      if (isMissingCollectionError(err)) {
        missingPbMortgageCollections.add(table);
        return {
          data: null,
          error: err,
          strippedColumns: Array.from(strippedColumnsSet),
          succeededIndices,
          failedRows,
        };
      }
      const errMsg = formatPocketBaseError(err, 'Mortgage record write failed');
      lastError = { message: errMsg, status: Number(err?.status ?? 0), raw: err };
      failedRows.push({ index: rowIdx, error: errMsg });
    }
  }

  if (results.length > 0) {
    invalidateMortgageCache();
    return {
      data: results,
      error: lastError,
      strippedColumns: Array.from(strippedColumnsSet),
      succeededIndices,
      failedRows,
    };
  }
  return {
    data: null,
    error: lastError,
    strippedColumns: Array.from(strippedColumnsSet),
    succeededIndices,
    failedRows,
  };
}

const parseMortgageMetadata = (rawMeta: any): Record<string, any> => {
  if (!rawMeta) return {};
  if (typeof rawMeta === 'object' && !Array.isArray(rawMeta)) return rawMeta;
  if (typeof rawMeta === 'string') {
    try {
      const parsed = JSON.parse(rawMeta);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      return {};
    }
  }
  return {};
};

const normalizeMortgageRecord = (rawRow: any, fallbackBankName?: string) => {
  const meta = parseMortgageMetadata(rawRow?.metadata);
  const bankSpecificMeta = {
    ...(meta?.bank_specific_data && typeof meta.bank_specific_data === 'object' ? meta.bank_specific_data : {}),
    ...(rawRow?.bank_specific_data && typeof rawRow.bank_specific_data === 'object' ? rawRow.bank_specific_data : {}),
  };
  // Overlay live PocketBase top-level fields on top of unpacked metadata while keeping non-empty metadata fields
  const row: Record<string, any> = {
    ...bankSpecificMeta,
    ...meta,
    ...rawRow,
  };
  // Preserve rich metadata status/stage/dates if top-level PocketBase fallback normalized them to empty
  if (!rawRow?.client_name && meta.client_name) row.client_name = meta.client_name;
  if (!rawRow?.mortgagor_name && meta.mortgagor_name) row.mortgagor_name = meta.mortgagor_name;
  if (!rawRow?.date_of_receipt && meta.date_of_receipt) row.date_of_receipt = meta.date_of_receipt;
  if (!rawRow?.month_sheet && meta.month_sheet) row.month_sheet = meta.month_sheet;
  if (!rawRow?.record_year && meta.record_year) row.record_year = meta.record_year;
  if (!rawRow?.status && meta.status) row.status = meta.status;
  if (meta.status && ['active', 'pending', 'in_progress', 'completed', 'Active'].includes(String(rawRow?.status || ''))) {
    row.status = meta.status;
  }

  const resolvedBank =
    row.client_bank_name || row.bank_name || fallbackBankName || 'Centenary Bank';

  // Bank Branch Station (lending bank's handling branch, e.g. Centenary Bank Kamwenge Branch)
  const resolvedBankBranch =
    row.bank_branch_station ??
    row.bankBranchStation ??
    row.bank_branch ??
    row.client_branch_location ??
    row.branch ??
    '';

  // Firm Branch Station (MK Advocates office processing instructions, e.g. Kampala Central (Head Office))
  const rawFirmBranchName =
    row.firm_branch_station || row.firmBranchStation || row.branch_name || row.branchName || '';
  const rawFirmBranchId = row.branch_id || row.branchId || '';
  const hasExplicitFirmBranch = Boolean(rawFirmBranchName || rawFirmBranchId);
  const resolvedFirmMeta = hasExplicitFirmBranch
    ? resolveBranchMeta(rawFirmBranchId || undefined, rawFirmBranchName || undefined)
    : null;
  const resolvedFirmBranch = rawFirmBranchName || resolvedFirmMeta?.name || '';
  const resolvedFirmBranchId = rawFirmBranchId || resolvedFirmMeta?.id || '';

  const resolvedClient =
    row.client_name || row.mortgagor_name || row.borrower_name || row.name || '';
  const stampDuty = Number(row.stamp_duty || 0);
  const extraCopies = Number(row.extra_copies || 0);
  const registrationFee = Number(row.registration_fee ?? row.registration ?? 0);
  const otherFees = Number(row.other_fees ?? row.other ?? row.other_disbursements ?? 0);
  const bankCharges = Number(row.bank_charges || 0);
  const transportVal = Number(row.transport || 0);
  const linkageFees = Number(row.linkage_fees || 0);
  const searchFee = Number(row.search_fee ?? bankSpecificMeta.search_fee ?? 0);
  const valuationFee = Number(row.valuation_fee ?? bankSpecificMeta.valuation_fee ?? 0);
  const courierFee = Number(row.courier_fee ?? bankSpecificMeta.courier_fee ?? 0);
  const computedDisbursements =
    stampDuty +
    extraCopies +
    registrationFee +
    otherFees +
    bankCharges +
    transportVal +
    linkageFees +
    searchFee +
    valuationFee +
    courierFee;
  const totalDisbursements =
    row.total_disbursements !== null &&
    row.total_disbursements !== undefined &&
    Number(row.total_disbursements) > 0
      ? Number(row.total_disbursements)
      : computedDisbursements;
  const legalFees = Number(row.legal_fees || 0);
  const vat18 = Number(row.vat_18 ?? row.vat ?? 0);
  const computedGrandTotal = totalDisbursements + legalFees + vat18;
  const grandTotal =
    row.grand_total !== null && row.grand_total !== undefined && Number(row.grand_total) > 0
      ? Number(row.grand_total)
      : computedGrandTotal;

  const resolvedLoanAmount =
    Number(row.loan_amount ?? 0) > 0
      ? Number(row.loan_amount)
      : Number(row.facility_amount ?? meta.loan_amount ?? 0);
  const resolvedDateOfReceipt =
    row.date_of_receipt ||
    (row.instruction_date ? normalizePbDateValue(row.instruction_date) : null) ||
    null;
  const resolvedRecordYear =
    Number(row.record_year || meta.record_year) ||
    (resolvedDateOfReceipt ? parseInt(String(resolvedDateOfReceipt).slice(0, 4), 10) : 0) ||
    (row.created ? new Date(row.created).getFullYear() : 0) ||
    new Date().getFullYear();

  const resolvedMortgageNo = resolveMortgageNumber(row);
  const normalizedStatus = normalizeMortgageStatus(
    meta.status &&
      ['active', 'pending', 'in_progress', 'completed', 'processing', 'registered', 'discharged', 'on_hold', 'closed', 'Active'].includes(
        String(rawRow?.status || '')
      )
      ? meta.status
      : row.status,
    Boolean(row.date_of_return)
  );

  return {
    ...row,
    id: row.id || `mc-${resolvedMortgageNo || Math.random()}`,
    client_bank_name: resolvedBank,
    bank_name: row.bank_name || row.client_bank_name || fallbackBankName || 'Centenary Bank',
    date_of_receipt: resolvedDateOfReceipt,
    bank_branch_station: resolvedBankBranch,
    bank_branch: resolvedBankBranch,
    client_branch_location: resolvedBankBranch,
    branch: resolvedBankBranch,
    firm_branch_station: resolvedFirmBranch,
    branch_name: resolvedFirmBranch,
    branch_id: resolvedFirmBranchId,
    client_name: resolvedClient,
    name: row.name || resolvedClient,
    borrower_name: row.borrower_name || resolvedClient,
    mortgagor_name: row.mortgagor_name || resolvedClient,
    mortgage_no: resolvedMortgageNo,
    file_number: row.file_number || resolvedMortgageNo || row.rim_no || row.title_no || '',
    rim_no: row.rim_no || resolvedMortgageNo || row.file_number || row.title_no || '',
    property_description:
      row.property_description ||
      row.description ||
      row.property ||
      row.security_description ||
      row.particulars ||
      row.title_deed_no ||
      row.title_no ||
      '',
    description:
      row.description ||
      row.property_description ||
      row.property ||
      row.security_description ||
      row.particulars ||
      row.title_no ||
      '',
    loan_amount: resolvedLoanAmount,
    facility_amount: resolvedLoanAmount,
    stamp_duty: stampDuty,
    extra_copies: extraCopies,
    registration: registrationFee,
    registration_fee: registrationFee,
    other: otherFees,
    other_fees: otherFees,
    other_disbursements: Number(row.other_disbursements ?? otherFees),
    bank_charges: bankCharges,
    transport: transportVal,
    linkage_fees: linkageFees,
    search_fee: searchFee,
    valuation_fee: valuationFee,
    courier_fee: courierFee,
    total_disbursements: totalDisbursements,
    legal_fees: legalFees,
    vat_18: vat18,
    grand_total: grandTotal,
    date_of_payment: row.date_of_payment || null,
    date_of_return: row.date_of_return || null,
    comments: row.comments || row.notes || '',
    source_sheet: row.source_sheet || '',
    record_year: resolvedRecordYear,
    month_sheet: row.month_sheet || '',
    status: normalizedStatus,
    department: row.department || 'Banking & Securities',
    created_at: row.created_at || row.created,
    updated_at: row.updated_at || row.updated,
  };
};

/**
 * MortgageService:
 * Unified, resilient service supporting central PocketBase persistence
 * and workstation multi-computer sync via /api/mortgages.
 */
export const MortgageService = {
  /**
   * Reads an Excel file client-side and returns sheet names + a parser bound to the workbook.
   */
  async readExcelWorkbook(file: File): Promise<{
    sheetNames: string[];
    extractRecords: (options: {
      bankName: string;
      monthSheet: string;
      recordYear: number;
      sheetSelection?: string;
      firmBranchStation?: string;
      branchId?: string;
    }) => any[];
  }> {
    const data = await file.arrayBuffer();
    const workbook = XLSX.read(data, { type: 'array' });
    return {
      sheetNames: workbook.SheetNames,
      extractRecords: (options) => extractRecordsFromWorkbook(workbook, options),
    };
  },

  /**
   * Imports pre-parsed Excel mortgage records for a selected bank, month, and year.
   * Uses a non-destructive additive strategy:
   * - Records carrying an existing UUID `id` are upserted on `onConflict: 'id'`
   * - New incoming records are strictly `.insert()`ed so existing `mortgage_cases` rows are NEVER wiped or replaced
   * Captures returned database UUIDs before syncing `/api/mortgages/batch` and `localStorage`.
   */
  async importExcelMortgages(
    records: any[],
    bankName: string,
    onProgress?: (msg: string) => void,
    userProfile?: any,
    userPermissions?: any
  ): Promise<{
    success: boolean;
    count: number;
    totalAttempted?: number;
    error?: string;
    cloudSaved?: boolean;
    cloudSavedCount?: number;
    failedCount?: number;
    failedRows?: Array<{ rowIndex: number; clientName: string; error: string }>;
    cloudError?: string;
  }> {
    try {
      if (isFinanceTrustBank(bankName)) {
        return await FtbMortgageService.importFtbMortgages(
          records,
          onProgress,
          userProfile,
          userPermissions
        );
      }
      if (isOpportunityBank(bankName)) {
        return await OpbMortgageService.importOpbMortgages(
          records,
          onProgress,
          userProfile,
          userPermissions
        );
      }

      const effectiveUser = getEffectiveUser(userProfile);
      const isStrictSuper = isStrictSuperAdmin(effectiveUser);
      if (!canUserImportMortgages(effectiveUser, userPermissions)) {
        const msg =
          'Permission Denied: Bulk Excel mortgage import requires a Super Admin role or explicit can_import_mortgages permission.';
        showCleanMessage(msg, 'warning');
        return { success: false, count: 0, error: msg };
      }

      if (
        !canUserAccessMortgageBank(effectiveUser, bankName) ||
        (Array.isArray(records) &&
          records.some((r) => !canUserAccessMortgageBank(effectiveUser, r?.bank_name || r?.client_bank_name)))
      ) {
        const msg = isEstherJeanUser(effectiveUser) && !isStrictSuper
          ? 'Restricted: Your account is authorized only for Finance Trust Bank and Opportunity Bank.'
          : 'Restricted: Importing mortgages for I&M Bank, Bank of Baroda, or KCB is currently limited to Super Admin users.';
        showCleanMessage(msg, 'warning');
        return { success: false, count: 0, error: msg };
      }

      if (!records || records.length === 0) {
        return { success: false, count: 0, error: 'No valid mortgage rows found to import.' };
      }

      if (onProgress) onProgress(`Validating and preparing ${records.length} records for ${bankName}...`);

      const defaultFirmMeta = resolveBranchMeta(effectiveUser.branchId, effectiveUser.branchName);

      const validationFailedRows: Array<{ rowIndex: number; clientName: string; error: string }> = [];
      const preparedRecords: any[] = [];

      records.forEach((r, idx) => {
        const sourceRowNum = Number(r?._sourceRowNumber || idx + 1);
        const validation = validateMortgageRequiredFields(r);
        if (validation.errors.length > 0) {
          validationFailedRows.push({
            rowIndex: sourceRowNum,
            clientName: validation.borrower_name || `Row ${sourceRowNum}`,
            error: validation.errors.join(' | '),
          });
          return;
        }
        const targetRecBank = r.bank_name || r.client_bank_name || bankName;
        const isCentenary = String(targetRecBank).trim().toLowerCase() === 'centenary bank';
        const rowFirmName = isCentenary
          ? ''
          : r.firm_branch_station || r.firmBranchStation || r.branch_name || r.branchName || defaultFirmMeta.name;
        const rowFirmId = isCentenary ? '' : r.branch_id || r.branchId || defaultFirmMeta.id;
        const firmMeta = !isCentenary ? resolveBranchMeta(rowFirmId, rowFirmName) : null;
        const { _sourceRowNumber, _validationErrors, ...cleanRow } = r;
        const normalized = normalizeMortgageRecord(
          {
            ...cleanRow,
            borrower_name: validation.borrower_name,
            client_name: validation.borrower_name,
            mortgagor_name: validation.borrower_name,
            mortgage_no: validation.mortgage_no,
            rim_no: validation.mortgage_no,
            file_number: String(cleanRow.file_number || validation.mortgage_no).trim(),
            status: normalizeMortgageStatus(cleanRow.status, Boolean(cleanRow.date_of_return)),
            firm_branch_station: isCentenary ? '' : rowFirmName || firmMeta?.name || '',
            branch_name: isCentenary ? '' : rowFirmName || firmMeta?.name || '',
            branch_id: isCentenary ? '' : firmMeta?.id || '',
          },
          targetRecBank
        );
        const hasRealId = Boolean(r.id && isValidRecordId(String(r.id)));
        preparedRecords.push({
          ...normalized,
          id: hasRealId ? String(r.id) : `mort-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          _hasUuid: hasRealId,
          _rowIndex: sourceRowNum,
        });
      });

      if (preparedRecords.length === 0) {
        const firstErr =
          validationFailedRows[0]?.error ||
          'Every row is missing a required Borrower Name or Mortgage / RIM No.';
        return {
          success: false,
          count: 0,
          totalAttempted: records.length,
          cloudSaved: false,
          cloudSavedCount: 0,
          failedCount: validationFailedRows.length,
          failedRows: validationFailedRows,
          cloudError: firstErr,
          error: `Validation failed: ${validationFailedRows.length} row(s) are missing Borrower Name or Mortgage / RIM No.`,
        };
      }

      let cloudError: string | undefined;
      let directCloudSavedCount = 0;
      const batchPayloadsForServer: any[] = [];
      const directFailedMap = new Map<number, { rowIndex: number; clientName: string; error: string }>();

      const chunkSize = 50;
      for (let i = 0; i < preparedRecords.length; i += chunkSize) {
        const rawChunk = preparedRecords.slice(i, i + chunkSize);
        const batchIndex = Math.floor(i / chunkSize) + 1;
        const totalBatches = Math.ceil(preparedRecords.length / chunkSize);
        if (onProgress) {
          onProgress(
            `Saving batch ${batchIndex} of ${totalBatches} (${Math.min(i + chunkSize, preparedRecords.length)}/${preparedRecords.length})...`
          );
        }

        const chunkWithUuid = rawChunk.filter((r) => r._hasUuid);
        const chunkToInsert = rawChunk.filter((r) => !r._hasUuid);

        if (chunkWithUuid.length > 0) {
          const upsertPayload = chunkWithUuid.map((r) => buildMortgageCasesRow(r, { includeId: true }));
          const upsertRes = await safeMortgageTableMutation('mortgage_cases', 'upsert', upsertPayload);
          const succeededMap = new Map<number, any>();
          if (Array.isArray(upsertRes.data)) {
            upsertRes.succeededIndices.forEach((localIdx, pos) => {
              succeededMap.set(localIdx, upsertRes.data![pos]);
            });
          }
          const failedByIdx = new Map<number, string>();
          upsertRes.failedRows.forEach((f) => failedByIdx.set(f.index, f.error));
          if (upsertRes.error?.message) {
            cloudError = upsertRes.error.message;
          }

          chunkWithUuid.forEach((item, localIdx) => {
            const savedCloudRow = succeededMap.get(localIdx);
            const { _hasUuid, _rowIndex, ...cleanItem } = item;
            if (savedCloudRow) {
              directCloudSavedCount += 1;
              batchPayloadsForServer.push({
                ...normalizeMortgageRecord({ ...cleanItem, ...savedCloudRow }, bankName),
                _clientCloudSaved: true,
                _rowIndex,
              });
            } else {
              const rowErr = failedByIdx.get(localIdx) || upsertRes.error?.message || 'Database write rejected';
              directFailedMap.set(_rowIndex, {
                rowIndex: _rowIndex,
                clientName: cleanItem.client_name || `Row ${_rowIndex}`,
                error: rowErr,
              });
              batchPayloadsForServer.push({
                ...cleanItem,
                _clientCloudSaved: false,
                _rowIndex,
              });
            }
          });
        }

        if (chunkToInsert.length > 0) {
          const insertPayload = chunkToInsert.map((r) => buildMortgageCasesRow(r, { includeId: false }));
          const insertRes = await safeMortgageTableMutation('mortgage_cases', 'insert', insertPayload);
          const succeededMap = new Map<number, any>();
          if (Array.isArray(insertRes.data)) {
            insertRes.succeededIndices.forEach((localIdx, pos) => {
              succeededMap.set(localIdx, insertRes.data![pos]);
            });
          }
          const failedByIdx = new Map<number, string>();
          insertRes.failedRows.forEach((f) => failedByIdx.set(f.index, f.error));
          if (insertRes.error?.message) {
            cloudError = insertRes.error.message;
          }

          chunkToInsert.forEach((item, localIdx) => {
            const savedCloudRow = succeededMap.get(localIdx);
            const { _hasUuid, _rowIndex, ...cleanItem } = item;
            if (savedCloudRow) {
              directCloudSavedCount += 1;
              batchPayloadsForServer.push({
                ...normalizeMortgageRecord({ ...cleanItem, ...savedCloudRow }, bankName),
                _clientCloudSaved: true,
                _rowIndex,
              });
            } else {
              const rowErr = failedByIdx.get(localIdx) || insertRes.error?.message || 'Database write rejected';
              directFailedMap.set(_rowIndex, {
                rowIndex: _rowIndex,
                clientName: cleanItem.client_name || `Row ${_rowIndex}`,
                error: rowErr,
              });
              batchPayloadsForServer.push({
                ...cleanItem,
                _clientCloudSaved: false,
                _rowIndex,
              });
            }
          });
        }
      }

      // Sync to central backend (/api/mortgages/batch):
      // Mirrors client-saved records to firm_database.json AND writes any remaining rows to central database via server
      let serverMirrorOk = false;
      let serverPbSavedCount = 0;
      let serverPbErrors: Array<{ rowIndex: number; clientName: string; error: string }> = [];
      let finalPersistedRecords: any[] = batchPayloadsForServer
        .filter((r) => r._clientCloudSaved)
        .map(({ _clientCloudSaved, _rowIndex, ...clean }) => clean);

      if (onProgress) onProgress(`Syncing ${preparedRecords.length} records with central server...`);

      try {
        const authHeaders = await buildMortgageAuthHeaders(effectiveUser);
        const apiBatchRes = await fetch('/api/mortgages/batch', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ records: batchPayloadsForServer, bank_name: bankName }),
        });
        const contentType = apiBatchRes.headers.get('content-type') || '';
        const apiJson = contentType.includes('application/json') ? await apiBatchRes.json().catch(() => null) : null;

        if (!apiBatchRes.ok) {
          if (apiBatchRes.status === 401 || apiBatchRes.status === 403) {
            return {
              success: false,
              count: 0,
              totalAttempted: preparedRecords.length,
              error:
                apiJson?.error ||
                'Forbidden: Bulk Excel mortgage import requires a Super Admin role or explicit can_import_mortgages permission.',
            };
          }
          if (!cloudError) {
            cloudError = apiJson?.error || `Server sync failed (HTTP ${apiBatchRes.status})`;
          }
        } else if (apiJson) {
          serverMirrorOk = true;
          serverPbSavedCount = Number(apiJson.pbSavedCount ?? 0);
          if (Array.isArray(apiJson.pbErrors) && apiJson.pbErrors.length > 0) {
            serverPbErrors = apiJson.pbErrors.map((e: any) => ({
              rowIndex: Number(e.rowIndex || 0),
              clientName: String(e.clientName || 'Unknown row'),
              error: String(e.error || 'Database write failed'),
            }));
            if (!cloudError) {
              cloudError = serverPbErrors[0]?.error;
            }
          }
          if (Array.isArray(apiJson.records) && apiJson.records.length > 0) {
            finalPersistedRecords = apiJson.records.map((rec: any) =>
              normalizeMortgageRecord(rec, rec.bank_name || rec.client_bank_name || bankName)
            );
          }
        }
      } catch (apiBatchErr: any) {
        console.warn('[MortgageService] /api/mortgages/batch network warning:', apiBatchErr);
      }

      // Compute final authoritative counts (including any rows rejected during pre-submit validation)
      const totalCloudSaved = Math.max(directCloudSavedCount, serverPbSavedCount);
      const syncFailedRows =
        serverMirrorOk
          ? serverPbErrors
          : Array.from(directFailedMap.values());
      const finalFailedRows = [...validationFailedRows, ...syncFailedRows];
      const cloudFullySaved = totalCloudSaved >= records.length && finalFailedRows.length === 0;

      // Mirror persisted records into browser localStorage ONLY when actually saved to cloud or server
      if (finalPersistedRecords.length > 0) {
        upsertLocalMortgagesBatch(finalPersistedRecords);
      }
      invalidateMortgageCache();

      if (totalCloudSaved === 0 && !serverMirrorOk) {
        const failureMsg =
          cloudError ||
          'Failed to save imported mortgages to the central database. Please check your connection and permissions.';
        return {
          success: false,
          count: 0,
          totalAttempted: records.length,
          cloudSaved: false,
          cloudSavedCount: 0,
          failedCount: finalFailedRows.length || records.length,
          failedRows: finalFailedRows,
          cloudError: failureMsg,
          error: failureMsg,
        };
      }

      if (totalCloudSaved === 0 && serverMirrorOk) {
        const syncErrMsg =
          cloudError ||
          finalFailedRows[0]?.error ||
          'Records could not be written to the central database for cross-computer sync.';
        return {
          success: false,
          count: finalPersistedRecords.length,
          totalAttempted: records.length,
          cloudSaved: false,
          cloudSavedCount: 0,
          failedCount: finalFailedRows.length || records.length,
          failedRows: finalFailedRows,
          cloudError: syncErrMsg,
          error: syncErrMsg,
        };
      }

      return {
        success: true,
        count: totalCloudSaved,
        totalAttempted: records.length,
        cloudSaved: cloudFullySaved,
        cloudSavedCount: totalCloudSaved,
        failedCount: finalFailedRows.length,
        failedRows: finalFailedRows,
        cloudError: cloudFullySaved ? undefined : cloudError || finalFailedRows[0]?.error,
      };
    } catch (err: any) {
      console.error('Error importing Excel records:', err);
      return {
        success: false,
        count: 0,
        error: err?.message || 'Failed to import Excel mortgage records.',
      };
    }
  },

  /**
   * Imports an Excel workbook (.xlsx/.xls) parsing each month sheet
   * and batch inserting into PocketBase and the firm server in chunks of 50.
   */
  async importCentenaryExcelFile(
    file: File,
    onProgress?: (msg: string) => void,
    bankName: string = 'Centenary Bank',
    monthSheet?: string,
    recordYear: number = new Date().getFullYear(),
    userProfile?: any,
    userPermissions?: any
  ): Promise<{ success: boolean; count: number; error?: string }> {
    try {
      const effectiveUser = getEffectiveUser(userProfile);
      if (!canUserImportMortgages(effectiveUser, userPermissions)) {
        const msg =
          'Permission Denied: Bulk Excel mortgage import requires a Super Admin role or explicit can_import_mortgages permission.';
        showCleanMessage(msg, 'warning');
        return { success: false, count: 0, error: msg };
      }
      if (!canUserAccessMortgageBank(effectiveUser, bankName)) {
        const msg =
          isEstherJeanUser(effectiveUser) && !isStrictSuperAdmin(effectiveUser)
            ? 'Restricted: Your account is authorized only for Finance Trust Bank and Opportunity Bank.'
            : 'Restricted: Importing mortgages for I&M Bank, Bank of Baroda, or KCB is currently limited to Super Admin users.';
        showCleanMessage(msg, 'warning');
        return { success: false, count: 0, error: msg };
      }
      if (onProgress) onProgress('Reading Excel file...');
      const wb = await this.readExcelWorkbook(file);
      const targetMonth = monthSheet || MONTHS[new Date().getMonth()];
      const allRecords = wb.extractRecords({
        bankName,
        monthSheet: targetMonth,
        recordYear,
        sheetSelection: 'ALL',
      });
      return await this.importExcelMortgages(allRecords, bankName, onProgress, userProfile, userPermissions);
    } catch (err: any) {
      console.error('Error processing file:', err);
      return {
        success: false,
        count: 0,
        error: err?.message || 'Failed to parse Excel file. Check console for details.',
      };
    }
  },
  /**
   * Fetches bank portfolio summaries for a specific financial year.
   * Deduplicated + short-lived cached, using compact field projections.
   */
  async fetchBankSummaries(
    year: number = 2026,
    userProfile?: any,
    options?: { branchId?: string; branchName?: string; forceRefresh?: boolean }
  ): Promise<{
    summaries: BankSummary[];
    hasCloudTable: boolean;
    errorNotice?: string;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    const canSeeRestrictedBanks = isStrictSuperAdmin(effectiveUser);
    const isEstherRestricted = !canSeeRestrictedBanks && isEstherJeanUser(effectiveUser);
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    const assignedBranch = resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName);
    const hasAccess = hasBuiltInMortgageViewAccess(effectiveUser) || hasCachedMortgageViewAccess(effectiveUser);
    const visibleBanks = DEFAULT_BANKS.filter((b) => hasEffectiveMortgageBankAccess(effectiveUser, b));
    const effectiveBranchId = isBranchScoped ? assignedBranch.id : options?.branchId;
    const effectiveBranchName = isBranchScoped ? assignedBranch.name : options?.branchName;
    const branchFilter = buildMortgageBranchFilter(effectiveBranchId, effectiveBranchName);
    const cacheKey = `mortgage:summaries:${year}:${canSeeRestrictedBanks}:${isEstherRestricted}:${isBranchScoped ? `${assignedBranch.id}:${visibleBanks.join('|')}` : 'unscoped'}:${branchFilter || 'all'}`;

    if (isBranchScoped && (!hasAccess || visibleBanks.length === 0)) {
      return {
        summaries: [],
        hasCloudTable: true,
      };
    }

    return cachedPbRequest(
      cacheKey,
      async () => {
        const grouped: { [key: string]: { count: number; totalLoan: number } } = {};
        visibleBanks.forEach((b) => {
          grouped[b] = { count: 0, totalLoan: 0 };
        });

        const hasCloudTable = true;
        const errorNotice: string | undefined = undefined;
        const seenIds = new Set<string>();

        if (!isEstherRestricted) {
          // 1. Query PocketBase `mortgage_cases` using valid live schema fields (including metadata & facility_amount)
          try {
            if (!missingPbMortgageCollections.has('mortgage_cases')) {
              let mcRes = await safePbGetFullList<any>('mortgage_cases', {
                sort: '-created',
                pageSize: 150,
                fields: 'id,bank_name,client_bank_name,facility_amount,branch_id,branch_name,bank_branch,branch,instruction_date,created,metadata',
                ...(branchFilter ? { filter: branchFilter } : {}),
                skipCache: options?.forceRefresh,
              });
              if (mcRes.missingCollection) missingPbMortgageCollections.add('mortgage_cases');
              if (
                !isBranchScoped &&
                branchFilter &&
                !mcRes.missingCollection &&
                (!Array.isArray(mcRes.data) || mcRes.data.length === 0)
              ) {
                const unfilteredRes = await safePbGetFullList<any>('mortgage_cases', {
                  sort: '-created',
                  pageSize: 150,
                  fields: 'id,bank_name,client_bank_name,facility_amount,branch_id,branch_name,bank_branch,branch,instruction_date,created,metadata',
                  skipCache: options?.forceRefresh,
                });
                if (Array.isArray(unfilteredRes.data) && unfilteredRes.data.length > 0) {
                  mcRes = unfilteredRes;
                }
              }
              if (Array.isArray(mcRes.data) && mcRes.data.length > 0) {
                mcRes.data.forEach((rawItem) => {
                  const item = normalizeMortgageRecord(rawItem);
                  if (item.record_year && Number(item.record_year) !== year) return;
                  const bank = item.bank_name || item.client_bank_name || 'Centenary Bank';
                  if (isFinanceTrustBank(bank) || isOpportunityBank(bank)) return;
                  if (!hasEffectiveMortgageBankAccess(effectiveUser, bank)) return;
                  if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(item, effectiveUser)) return;
                  if (item.id && seenIds.has(String(item.id))) return;
                  if (item.id) seenIds.add(String(item.id));
                  if (!grouped[bank]) grouped[bank] = { count: 0, totalLoan: 0 };
                  grouped[bank].count += 1;
                  grouped[bank].totalLoan += Number(item.loan_amount || 0);
                });
              }
            }
          } catch (e: any) {
            console.info('[MortgageService] Central database summary notice:', e?.message);
          }

          // 2. Merge central backend API (/api/mortgages) deduplicating by id
          try {
            const authHeaders = await buildMortgageAuthHeaders(userProfile);
            const syncQuery = options?.forceRefresh ? '&sync=1' : '';
            const res = await fetch(`/api/mortgages?record_year=${year}${syncQuery}`, { headers: authHeaders });
            const contentType = res.headers.get('content-type') || '';
            if (res.ok && contentType.includes('application/json')) {
              const json = await res.json();
              if (json.data && Array.isArray(json.data)) {
                json.data.forEach((rawItem: any) => {
                  const item = normalizeMortgageRecord(rawItem);
                  if (item.record_year && Number(item.record_year) !== year) return;
                  const bank = item.client_bank_name || item.bank_name || 'Centenary Bank';
                  if (isFinanceTrustBank(bank) || isOpportunityBank(bank)) return;
                  if (!hasEffectiveMortgageBankAccess(effectiveUser, bank)) return;
                  if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(item, effectiveUser)) return;
                  if (item.id && seenIds.has(String(item.id))) return;
                  if (item.id) seenIds.add(String(item.id));
                  if (!grouped[bank]) grouped[bank] = { count: 0, totalLoan: 0 };
                  grouped[bank].count += 1;
                  grouped[bank].totalLoan += Number(item.loan_amount || 0);
                });
              }
            }
          } catch {
            // Optional local backend unavailable in static deployments
          }

          // 3. Also merge browser localStorage mirror deduplicating by id
          readLocalMortgages().forEach((rawItem: any) => {
            const item = normalizeMortgageRecord(rawItem);
            if (item.record_year && Number(item.record_year) !== year) return;
            const bank = item.client_bank_name || item.bank_name || 'Centenary Bank';
            if (isFinanceTrustBank(bank) || isOpportunityBank(bank)) return;
            if (!hasEffectiveMortgageBankAccess(effectiveUser, bank)) return;
            if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(item, effectiveUser)) return;
            if (item.id && seenIds.has(String(item.id))) return;
            if (item.id) seenIds.add(String(item.id));
            if (!grouped[bank]) grouped[bank] = { count: 0, totalLoan: 0 };
            grouped[bank].count += 1;
            grouped[bank].totalLoan += Number(item.loan_amount || 0);
          });
        }

        // 4. Populate Finance Trust Bank exclusively from its independent `ftb_mortgages` collection
        if (hasEffectiveMortgageBankAccess(effectiveUser, 'Finance Trust')) {
          try {
            const ftbSummary = await FtbMortgageService.fetchFtbSummary(year, userProfile, options);
            grouped['Finance Trust'] = {
              count: ftbSummary.file_count,
              totalLoan: ftbSummary.total_loan,
            };
          } catch {
            grouped['Finance Trust'] = grouped['Finance Trust'] || { count: 0, totalLoan: 0 };
          }
        }

        // 5. Populate Opportunity Bank exclusively from its independent `opb_mortgages` collection
        if (hasEffectiveMortgageBankAccess(effectiveUser, 'Opportunity Bank')) {
          try {
            const opbSummary = await OpbMortgageService.fetchOpbSummary(year, userProfile, options);
            grouped['Opportunity Bank'] = {
              count: opbSummary.file_count,
              totalLoan: opbSummary.total_loan,
            };
          } catch {
            grouped['Opportunity Bank'] = grouped['Opportunity Bank'] || { count: 0, totalLoan: 0 };
          }
        }

        return {
          summaries: Object.keys(grouped).map((bank) => ({
            bank_name: bank,
            file_count: grouped[bank].count,
            total_loan: grouped[bank].totalLoan,
          })),
          hasCloudTable,
          errorNotice,
        };
      },
      15000,
      options?.forceRefresh
    );
  },

  /**
   * Fetches all visible mortgage records in a single deduplicated, branch-scoped request
   * instead of firing parallel per-bank requests across all 7 lending institutions.
   */
  getCachedMortgagesSnapshot(userProfile?: any): any[] {
    const effectiveUser = getEffectiveUser(userProfile);
    if (!isStrictSuperAdmin(effectiveUser) && isEstherJeanUser(effectiveUser)) {
      return [];
    }
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    if (isBranchScoped && !hasCachedMortgageViewAccess(effectiveUser)) {
      return [];
    }
    const activeUserKey = String(effectiveUser?.id || effectiveUser?.email || 'anon').trim().toLowerCase();
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem(MORTGAGES_SNAPSHOT_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (
            Array.isArray(parsed?.items) &&
            (!parsed.userKey || parsed.userKey === activeUserKey)
          ) {
            return parsed.items.filter((row: any) => {
              const bank = row?.client_bank_name || row?.bank_name || '';
              if (!hasEffectiveMortgageBankAccess(effectiveUser, bank)) return false;
              if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(row, effectiveUser)) return false;
              return true;
            });
          }
        }
      }
    } catch {
      // ignore
    }
    return readLocalMortgages().filter((row: any) => {
      const bank = row?.client_bank_name || row?.bank_name || '';
      if (!hasEffectiveMortgageBankAccess(effectiveUser, bank)) return false;
      if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(row, effectiveUser)) return false;
      return true;
    });
  },

  async fetchAllMortgages(
    userProfile?: any,
    options?: { branchId?: string; branchName?: string; forceRefresh?: boolean }
  ): Promise<any[]> {
    const effectiveUser = getEffectiveUser(userProfile);
    const canSeeRestrictedBanks = isStrictSuperAdmin(effectiveUser);
    const isEstherRestricted = !canSeeRestrictedBanks && isEstherJeanUser(effectiveUser);
    if (isEstherRestricted) {
      return [];
    }
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    if (isBranchScoped && !hasCachedMortgageViewAccess(effectiveUser)) {
      return [];
    }
    const assignedBranch = resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName);
    const activeUserKey = String(effectiveUser?.id || effectiveUser?.email || 'anon').trim().toLowerCase();
    const effectiveBranchId = isBranchScoped ? assignedBranch.id : options?.branchId;
    const effectiveBranchName = isBranchScoped ? assignedBranch.name : options?.branchName;
    const branchFilter = buildMortgageBranchFilter(effectiveBranchId, effectiveBranchName);
    const visibleKey = isBranchScoped ? getEffectiveVisibleBanksForUser(effectiveUser).join('|') : 'unscoped';
    const cacheKey = `mortgage:all:${activeUserKey}:${canSeeRestrictedBanks}:${isEstherRestricted}:${isBranchScoped ? `${assignedBranch.id}:${visibleKey}` : 'unscoped'}:${branchFilter || 'all'}`;

    return cachedPbRequest(
      cacheKey,
      async () => {
        const combined: any[] = [];
        const indexById = new Map<string, number>();

        const mergeRecord = (normalized: any, preferNewerLocal = false) => {
          const recBank = normalized.client_bank_name || normalized.bank_name || '';
          if (isFinanceTrustBank(recBank) || isOpportunityBank(recBank)) return;
          if (!hasEffectiveMortgageBankAccess(effectiveUser, recBank)) return;
          if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(normalized, effectiveUser)) return;
          const id = String(normalized.id);
          const existingIdx = indexById.get(id);
          if (existingIdx === undefined) {
            indexById.set(id, combined.length);
            combined.push(normalized);
            return;
          }
          const existing = combined[existingIdx];
          if (!preferNewerLocal) {
            combined[existingIdx] = normalizeMortgageRecord({ ...normalized, ...existing }, recBank);
            return;
          }
          const existingTime = existing.updated_at ? new Date(existing.updated_at).getTime() : 0;
          const incomingTime = normalized.updated_at ? new Date(normalized.updated_at).getTime() : 0;
          if (incomingTime > 0 && incomingTime >= existingTime) {
            combined[existingIdx] = normalizeMortgageRecord({ ...existing, ...normalized }, recBank);
          } else {
            combined[existingIdx] = normalizeMortgageRecord({ ...normalized, ...existing }, recBank);
          }
        };

        if (!missingPbMortgageCollections.has('mortgage_cases')) {
          let mcRes = await safePbGetFullList<any>('mortgage_cases', {
            sort: '-created',
            pageSize: 150,
            ...(branchFilter ? { filter: branchFilter } : {}),
            skipCache: options?.forceRefresh,
          });
          if (mcRes.missingCollection) missingPbMortgageCollections.add('mortgage_cases');
          if (
            !isBranchScoped &&
            branchFilter &&
            !mcRes.missingCollection &&
            (!Array.isArray(mcRes.data) || mcRes.data.length === 0)
          ) {
            const unfilteredRes = await safePbGetFullList<any>('mortgage_cases', {
              sort: '-created',
              pageSize: 150,
              skipCache: options?.forceRefresh,
            });
            if (Array.isArray(unfilteredRes.data) && unfilteredRes.data.length > 0) {
              mcRes = unfilteredRes;
            }
          }
          if (Array.isArray(mcRes.data) && mcRes.data.length > 0) {
            mcRes.data.forEach((row) => {
              const bank = row.bank_name || row.client_bank_name || 'Centenary Bank';
              if (!hasEffectiveMortgageBankAccess(effectiveUser, bank)) return;
              mergeRecord(normalizeMortgageRecord(row, bank), false);
            });
          }
        }

        if (!missingPbMortgageCollections.has('centenary_mortgage_cases')) {
          try {
            const centRes = await safePbGetFullList<any>('centenary_mortgage_cases', {
              sort: '-created',
              pageSize: 150,
              skipCache: options?.forceRefresh,
            });
            if (centRes.missingCollection) missingPbMortgageCollections.add('centenary_mortgage_cases');
            if (Array.isArray(centRes.data) && centRes.data.length > 0) {
              centRes.data.forEach((row) => {
                mergeRecord(normalizeMortgageRecord(row, 'Centenary Bank'), false);
              });
            }
          } catch {
            // optional legacy collection
          }
        }

        try {
          const authHeaders = await buildMortgageAuthHeaders(userProfile);
          const syncUrl = options?.forceRefresh ? '/api/mortgages?sync=1' : '/api/mortgages';
          const res = await fetch(syncUrl, { headers: authHeaders });
          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('application/json')) {
            const json = await res.json();
            if (json.data && Array.isArray(json.data)) {
              json.data.forEach((row: any) => {
                const bank = row.client_bank_name || row.bank_name || 'Centenary Bank';
                mergeRecord(normalizeMortgageRecord(row, bank), true);
              });
            }
          }
        } catch {
          // Optional local backend unavailable in static deployments
        }

        readLocalMortgages().forEach((row: any) => {
          const bank = row.client_bank_name || row.bank_name || 'Centenary Bank';
          mergeRecord(normalizeMortgageRecord(row, bank), true);
        });

        if (!branchFilter && !isBranchScoped && typeof window !== 'undefined' && window.localStorage) {
          try {
            window.localStorage.setItem(
              MORTGAGES_SNAPSHOT_KEY,
              JSON.stringify({ savedAt: Date.now(), userKey: activeUserKey, items: combined })
            );
          } catch {
            // ignore storage quota errors
          }
        }

        return combined;
      },
      45000,
      options?.forceRefresh
    );
  },

  /**
   * Fetches mortgage registers strictly for the active bank (never loading unrelated banks
   * or querying centenary_mortgage_cases for non-Centenary institutions).
   */
  async fetchMortgages(
    bankName: string,
    userProfile?: any,
    options?: { branchId?: string; branchName?: string; forceRefresh?: boolean }
  ): Promise<any[]> {
    if (isFinanceTrustBank(bankName)) {
      return await FtbMortgageService.fetchFtbMortgages(userProfile, options);
    }
    if (isOpportunityBank(bankName)) {
      return await OpbMortgageService.fetchOpbMortgages(userProfile, options);
    }

    const effectiveUser = getEffectiveUser(userProfile);
    if (!hasEffectiveMortgageBankAccess(effectiveUser, bankName)) {
      return [];
    }
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    if (isBranchScoped && !hasCachedMortgageViewAccess(effectiveUser)) {
      return [];
    }
    const assignedBranch = resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName);

    const targetBankClean = bankName.trim();
    const targetBankLower = targetBankClean.toLowerCase();
    const isCentenaryTarget = isCentenaryBankName(targetBankClean);
    const bankSearchToken = isCentenaryTarget
      ? 'Centenary'
      : targetBankLower.includes('i&m')
      ? 'I&M'
      : targetBankLower.includes('baroda')
      ? 'Baroda'
      : targetBankLower.includes('kcb')
      ? 'KCB'
      : targetBankLower.includes('rushere')
      ? 'Rushere'
      : targetBankClean;
    const safeToken = escapePbFilterValue(bankSearchToken);
    const bankPbFilter = `(bank_name~"${safeToken}" || client_bank_name~"${safeToken}")`;
    const effectiveBranchId = isBranchScoped ? assignedBranch.id : options?.branchId;
    const effectiveBranchName = isBranchScoped ? assignedBranch.name : options?.branchName;
    const branchFilter = buildMortgageBranchFilter(effectiveBranchId, effectiveBranchName);
    const activeUserKey = String(effectiveUser?.id || effectiveUser?.email || 'anon').trim().toLowerCase();
    const cacheKey = `mortgage:bank:${targetBankLower}:${activeUserKey}:${isBranchScoped ? assignedBranch.id : 'unscoped'}:${branchFilter || 'all'}`;

    const matchesTargetBank = (row: any): boolean => {
      const cb = String(row?.client_bank_name || '').trim().toLowerCase();
      const bn = String(row?.bank_name || '').trim().toLowerCase();
      return (
        cb === targetBankLower ||
        bn === targetBankLower ||
        (targetBankLower !== '' && (cb.includes(targetBankLower) || bn.includes(targetBankLower))) ||
        (bankSearchToken.toLowerCase() !== '' &&
          (cb.includes(bankSearchToken.toLowerCase()) || bn.includes(bankSearchToken.toLowerCase())))
      );
    };

    return cachedPbRequest(
      cacheKey,
      async () => {
        const combined: any[] = [];
        const indexById = new Map<string, number>();

        const mergeRecord = (normalized: any, preferIncoming = false) => {
          if (!matchesTargetBank(normalized)) return;
          if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(normalized, effectiveUser)) return;
          const recBank = normalized.client_bank_name || normalized.bank_name || targetBankClean;
          const id = String(normalized.id || '').trim();
          if (!id) return;
          const existingIdx = indexById.get(id);
          if (existingIdx === undefined) {
            indexById.set(id, combined.length);
            combined.push(normalized);
            return;
          }
          const existing = combined[existingIdx];
          if (!preferIncoming) {
            combined[existingIdx] = normalizeMortgageRecord({ ...normalized, ...existing }, recBank);
            return;
          }
          const existingTime = existing.updated_at ? new Date(existing.updated_at).getTime() : 0;
          const incomingTime = normalized.updated_at ? new Date(normalized.updated_at).getTime() : 0;
          if (incomingTime > 0 && incomingTime >= existingTime) {
            combined[existingIdx] = normalizeMortgageRecord({ ...existing, ...normalized }, recBank);
          } else {
            combined[existingIdx] = normalizeMortgageRecord({ ...normalized, ...existing }, recBank);
          }
        };

        const combinedFilter = branchFilter ? `${bankPbFilter} && (${branchFilter})` : bankPbFilter;

        await Promise.all([
          (async () => {
            if (missingPbMortgageCollections.has('mortgage_cases')) return;
            let mcRes = await safePbGetFullList<any>('mortgage_cases', {
              sort: '-created',
              pageSize: 150,
              filter: combinedFilter,
              skipCache: options?.forceRefresh,
            });
            if (mcRes.missingCollection) missingPbMortgageCollections.add('mortgage_cases');
            if (
              !isBranchScoped &&
              branchFilter &&
              !mcRes.missingCollection &&
              (!Array.isArray(mcRes.data) || mcRes.data.length === 0)
            ) {
              const unfilteredBankRes = await safePbGetFullList<any>('mortgage_cases', {
                sort: '-created',
                pageSize: 150,
                filter: bankPbFilter,
                skipCache: options?.forceRefresh,
              });
              if (Array.isArray(unfilteredBankRes.data) && unfilteredBankRes.data.length > 0) {
                mcRes = unfilteredBankRes;
              }
            }
            if (Array.isArray(mcRes.data) && mcRes.data.length > 0) {
              mcRes.data.forEach((row) => mergeRecord(normalizeMortgageRecord(row, targetBankClean), false));
            }
          })(),
          (async () => {
            if (!isCentenaryTarget || missingPbMortgageCollections.has('centenary_mortgage_cases')) return;
            try {
              const centRes = await safePbGetFullList<any>('centenary_mortgage_cases', {
                sort: '-created',
                pageSize: 150,
                skipCache: options?.forceRefresh,
              });
              if (centRes.missingCollection) missingPbMortgageCollections.add('centenary_mortgage_cases');
              if (Array.isArray(centRes.data) && centRes.data.length > 0) {
                centRes.data.forEach((row) => mergeRecord(normalizeMortgageRecord(row, 'Centenary Bank'), false));
              }
            } catch {
              // optional legacy collection
            }
          })(),
          (async () => {
            try {
              const authHeaders = await buildMortgageAuthHeaders(userProfile);
              const syncFlag = options?.forceRefresh ? '&sync=1' : '';
              const res = await fetch(
                `/api/mortgages?client_bank_name=${encodeURIComponent(targetBankClean)}${syncFlag}`,
                { headers: authHeaders }
              );
              const contentType = res.headers.get('content-type') || '';
              if (res.ok && contentType.includes('application/json')) {
                const json = await res.json();
                if (Array.isArray(json.data)) {
                  json.data.forEach((row: any) => mergeRecord(normalizeMortgageRecord(row, targetBankClean), true));
                }
              }
            } catch {
              // Optional local backend unavailable in static deployments
            }
          })(),
        ]);

        readLocalMortgages().forEach((row: any) => {
          mergeRecord(normalizeMortgageRecord(row, targetBankClean), true);
        });

        combined.sort((a: any, b: any) => {
          const dateDiff = String(b.date_of_receipt || '').localeCompare(String(a.date_of_receipt || ''));
          if (dateDiff !== 0) return dateDiff;
          return String(b.created_at || b.created || '').localeCompare(String(a.created_at || a.created || ''));
        });

        return combined;
      },
      25000,
      options?.forceRefresh
    );
  },

  /**
   * Fetches all Centenary Bank mortgage records from PocketBase (`mortgage_cases` &
   * `centenary_mortgage_cases`), central backend `/api/mortgages`, and local fallback
   * using ONLY valid PocketBase sort/filter columns so cross-computer loads never fail with HTTP 400.
   */
  async fetchCentenaryRecordsCombined(
    filters?: {
      search?: string;
      month?: string;
      branch?: string;
      status?: string;
      department?: string;
      lawyerId?: string;
    },
    options?: { forceRefresh?: boolean; userProfile?: any }
  ): Promise<{
    records: any[];
    source: 'mortgage_cases' | 'centenary_mortgage_cases' | 'local';
  }> {
    const effectiveUser = getEffectiveUser(options?.userProfile);
    if (!hasEffectiveMortgageBankAccess(effectiveUser, 'Centenary Bank')) {
      return { records: [], source: 'local' };
    }
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    if (isBranchScoped && !hasCachedMortgageViewAccess(effectiveUser)) {
      return { records: [], source: 'local' };
    }
    const assignedBranch = resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName);
    const searchQ = (filters?.search || '').trim().toLowerCase();
    const monthQ = (filters?.month || '').trim().toLowerCase();
    const branchQ = (filters?.branch || '').trim().toLowerCase();
    const statusQ = (filters?.status || '').trim().toLowerCase();
    const deptQ = (filters?.department || '').trim();
    const lawyerQ = (filters?.lawyerId || '').trim();

    const baseCacheKey = `mortgage:centenary:base:${isBranchScoped ? assignedBranch.id : 'all'}`;
    const baseData = await cachedPbRequest(
      baseCacheKey,
      async () => {
        const byId = new Map<string, any>();
        let primarySource: 'mortgage_cases' | 'centenary_mortgage_cases' | 'local' = 'local';

        const upsertCombined = (rawRow: any, preferIncoming = false) => {
          const norm = normalizeMortgageRecord(rawRow, 'Centenary Bank');
          if (!isCentenaryBankName(norm.client_bank_name || norm.bank_name || 'Centenary Bank')) return;
          if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(norm, effectiveUser)) return;
          const id = String(norm.id || '').trim();
          if (!id) return;
          const existing = byId.get(id);
          if (!existing) {
            byId.set(id, norm);
            return;
          }
          if (preferIncoming) {
            byId.set(id, normalizeMortgageRecord({ ...existing, ...norm }, 'Centenary Bank'));
          } else {
            byId.set(id, normalizeMortgageRecord({ ...norm, ...existing }, 'Centenary Bank'));
          }
        };

        // 1. Live PocketBase `mortgage_cases` using strictly valid columns (sort: -created)
        if (!missingPbMortgageCollections.has('mortgage_cases')) {
          try {
            const mcRes = await safePbGetFullList<any>('mortgage_cases', {
              filter: '(bank_name~"Centenary" || client_bank_name~"Centenary")',
              sort: '-created',
              pageSize: 150,
              skipCache: options?.forceRefresh,
            });
            if (mcRes.missingCollection) missingPbMortgageCollections.add('mortgage_cases');
            if (Array.isArray(mcRes.data) && mcRes.data.length > 0) {
              primarySource = 'mortgage_cases';
              mcRes.data.forEach((row) => upsertCombined(row, false));
            }
          } catch (err: any) {
            if (isMissingCollectionError(err)) missingPbMortgageCollections.add('mortgage_cases');
          }
        }

        // 2. Live PocketBase `centenary_mortgage_cases` (sort: -created)
        if (!missingPbMortgageCollections.has('centenary_mortgage_cases')) {
          try {
            const centRes = await safePbGetFullList<any>('centenary_mortgage_cases', {
              sort: '-created',
              pageSize: 150,
              skipCache: options?.forceRefresh,
            });
            if (centRes.missingCollection) missingPbMortgageCollections.add('centenary_mortgage_cases');
            if (Array.isArray(centRes.data) && centRes.data.length > 0) {
              if (primarySource === 'local') primarySource = 'centenary_mortgage_cases';
              centRes.data.forEach((row) => upsertCombined(row, false));
            }
          } catch (err: any) {
            if (isMissingCollectionError(err)) missingPbMortgageCollections.add('centenary_mortgage_cases');
          }
        }

        // 3. Central server mirror (/api/mortgages) so server-persisted records sync across computers
        try {
          const authHeaders = await buildMortgageAuthHeaders(options?.userProfile);
          const syncFlag = options?.forceRefresh ? '&sync=1' : '';
          const res = await fetch(
            `/api/mortgages?client_bank_name=${encodeURIComponent('Centenary Bank')}${syncFlag}`,
            { headers: authHeaders }
          );
          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('application/json')) {
            const json = await res.json();
            if (Array.isArray(json.data) && json.data.length > 0) {
              if (primarySource === 'local') primarySource = 'mortgage_cases';
              json.data.forEach((row: any) => upsertCombined(row, false));
            }
          }
        } catch {
          // Optional local backend unavailable in static deployments
        }

        // 4. Browser localStorage fallback (additive only; never overwrites fresher cloud records)
        readLocalMortgages().forEach((row: any) => {
          if (isCentenaryBankName(row.client_bank_name || row.bank_name || 'Centenary Bank')) {
            upsertCombined(row, false);
          }
        });

        const sorted = Array.from(byId.values()).sort((a: any, b: any) => {
          const dateDiff = String(b.date_of_receipt || '').localeCompare(String(a.date_of_receipt || ''));
          if (dateDiff !== 0) return dateDiff;
          return String(b.created_at || b.created || '').localeCompare(String(a.created_at || a.created || ''));
        });

        return { records: sorted, source: primarySource };
      },
      10000,
      options?.forceRefresh
    );

    const filtered = baseData.records.filter((m: any) => {
      if (searchQ) {
        const hit =
          String(m.client_name || '').toLowerCase().includes(searchQ) ||
          String(m.mortgagor_name || '').toLowerCase().includes(searchQ) ||
          String(m.borrower_name || '').toLowerCase().includes(searchQ) ||
          String(m.rim_no || '').toLowerCase().includes(searchQ) ||
          String(m.file_number || '').toLowerCase().includes(searchQ) ||
          String(m.branch || '').toLowerCase().includes(searchQ) ||
          String(m.bank_branch_station || '').toLowerCase().includes(searchQ) ||
          String(m.property_description || '').toLowerCase().includes(searchQ);
        if (!hit) return false;
      }
      if (monthQ) {
        const shortMonth = monthQ.slice(0, 3);
        const ms = String(m.month_sheet || '').toLowerCase();
        const ss = String(m.source_sheet || '').toLowerCase();
        if (!ms.includes(monthQ) && !ms.includes(shortMonth) && !ss.includes(monthQ)) {
          return false;
        }
      }
      if (branchQ && branchQ !== 'all') {
        const brText = `${m.bank_branch_station || ''} ${m.branch || ''} ${m.client_branch_location || ''} ${m.firm_branch_station || ''}`.toLowerCase();
        if (!brText.includes(branchQ)) return false;
      }
      if (statusQ && statusQ !== 'all') {
        if (!String(m.status || '').toLowerCase().includes(statusQ)) return false;
      }
      if (deptQ && deptQ !== 'ALL') {
        if (String(m.department || '') !== deptQ) return false;
      }
      if (lawyerQ && lawyerQ !== 'ALL') {
        if (String(m.assigned_lawyer_id || '') !== lawyerQ) return false;
      }
      return true;
    });

    return { records: filtered, source: baseData.source };
  },

  /**
   * Fetches a single paginated slice (default 25 rows, max 100) for ONLY the active bank,
   * avoiding full-collection scans on initial open while keeping totals and filters accurate.
   */
  async fetchBankMortgagesPage(
    bankName: string,
    page: number = 1,
    pageSize: number = 25,
    filters?: {
      search?: string;
      month?: string;
      branch?: string;
      status?: string;
      department?: string;
      lawyerId?: string;
    },
    options?: { forceRefresh?: boolean; userProfile?: any; branchId?: string; branchName?: string }
  ): Promise<{
    data: any[];
    count: number;
    page: number;
    pageSize: number;
    source: 'mortgage_cases' | 'centenary_mortgage_cases' | 'local';
    summary: {
      totalCount: number;
      totalLoan: number;
      totalDisbursements: number;
      totalLegalFees: number;
      totalVat: number;
      totalGrandTotal: number;
      branches: string[];
    };
  }> {
    const emptySummary = {
      totalCount: 0,
      totalLoan: 0,
      totalDisbursements: 0,
      totalLegalFees: 0,
      totalVat: 0,
      totalGrandTotal: 0,
      branches: [] as string[],
    };

    const effectiveUser = getEffectiveUser(options?.userProfile);
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    const hasAccess =
      hasBuiltInMortgageViewAccess(effectiveUser) || hasCachedMortgageViewAccess(effectiveUser);
    if (!hasEffectiveMortgageBankAccess(effectiveUser, bankName) || !hasAccess) {
      return {
        data: [],
        count: 0,
        page: 1,
        pageSize,
        source: 'local',
        summary: emptySummary,
      };
    }

    const assignedBranch = resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName);
    const effectiveBranchId = isBranchScoped ? assignedBranch.id : options?.branchId;
    const effectiveBranchName = isBranchScoped ? assignedBranch.name : options?.branchName;

    const safePage = Math.max(1, Math.floor(Number(page) || 1));
    const safePageSize = Math.max(1, Math.min(100, Math.floor(Number(pageSize) || 25)));
    const cleanBank = bankName.trim();
    const bankLower = cleanBank.toLowerCase();
    const isCentenaryTarget = isCentenaryBankName(cleanBank);
    const bankToken = isCentenaryTarget
      ? 'Centenary'
      : bankLower.includes('i&m')
      ? 'I&M'
      : bankLower.includes('baroda')
      ? 'Baroda'
      : bankLower.includes('kcb')
      ? 'KCB'
      : bankLower.includes('rushere')
      ? 'Rushere'
      : cleanBank;
    const safeToken = escapePbFilterValue(bankToken);
    const bankPbFilter = `(bank_name~"${safeToken}" || client_bank_name~"${safeToken}")`;
    const branchFilter = buildMortgageBranchFilter(effectiveBranchId, effectiveBranchName);
    const hasUiFilters = Boolean(
      (filters?.search || '').trim() ||
        (filters?.month || '').trim() ||
        ((filters?.branch || '').trim() && filters?.branch !== 'ALL') ||
        ((filters?.status || '').trim() && filters?.status !== 'ALL') ||
        ((filters?.department || '').trim() && filters?.department !== 'ALL') ||
        ((filters?.lawyerId || '').trim() && filters?.lawyerId !== 'ALL')
    );

    const activeUserKey = String(effectiveUser?.id || effectiveUser?.email || 'anon').trim().toLowerCase();
    const filterKey = JSON.stringify({
      search: (filters?.search || '').trim(),
      month: (filters?.month || '').trim(),
      branch: (filters?.branch || '').trim(),
      status: (filters?.status || '').trim(),
      department: (filters?.department || '').trim(),
      lawyerId: (filters?.lawyerId || '').trim(),
      branchId: effectiveBranchId || 'all',
      isBranchScoped,
    });
    const cacheKey = `mortgage:page:${bankLower}:${activeUserKey}:${safePage}:${safePageSize}:${filterKey}`;

    return cachedPbRequest(
      cacheKey,
      async () => {
        // 1. Always query paginated server endpoint for active bank (+ server summary & filters)
        let apiOk = false;
        let apiRows: any[] = [];
        let apiTotal = 0;
        let apiSummary: typeof emptySummary | null = null;

        const apiPromise = (async () => {
          try {
            const authHeaders = await buildMortgageAuthHeaders(effectiveUser);
            const params = new URLSearchParams({
              client_bank_name: cleanBank,
              page: String(safePage),
              limit: String(safePageSize),
            });
            if (options?.forceRefresh) params.set('sync', '1');
            if (effectiveBranchId && effectiveBranchId !== 'all') params.set('branch_id', effectiveBranchId);
            if (filters?.search?.trim()) params.set('search', filters.search.trim());
            if (filters?.month?.trim()) params.set('month', filters.month.trim());
            if (filters?.branch?.trim() && filters.branch !== 'ALL') params.set('branch', filters.branch.trim());
            if (filters?.status?.trim() && filters.status !== 'ALL') params.set('status', filters.status.trim());
            if (filters?.department?.trim() && filters.department !== 'ALL') params.set('department', filters.department.trim());
            if (filters?.lawyerId?.trim() && filters.lawyerId !== 'ALL') params.set('lawyerId', filters.lawyerId.trim());

            const res = await fetch(`/api/mortgages?${params.toString()}`, { headers: authHeaders });
            const ct = res.headers.get('content-type') || '';
            if (res.ok && ct.includes('application/json')) {
              const json = await res.json();
              if (json?.success && Array.isArray(json.data)) {
                apiOk = true;
                apiRows = json.data
                  .map((r: any) => normalizeMortgageRecord(r, cleanBank))
                  .filter((r: any) => !isBranchScoped || doesMortgageRecordMatchAssignedBranch(r, effectiveUser));
                apiTotal = isBranchScoped ? apiRows.length : Number(json.total ?? apiRows.length) || 0;
                if (json.summary) {
                  apiSummary = {
                    totalCount: isBranchScoped ? apiRows.length : Number(json.summary.totalCount ?? apiTotal) || 0,
                    totalLoan: Number(json.summary.totalLoan || 0),
                    totalDisbursements: Number(json.summary.totalDisbursements || 0),
                    totalLegalFees: Number(json.summary.totalLegalFees || 0),
                    totalVat: Number(json.summary.totalVat || 0),
                    totalGrandTotal: Number(json.summary.totalGrandTotal || 0),
                    branches: isBranchScoped
                      ? [assignedBranch.name]
                      : Array.isArray(json.summary.branches)
                      ? json.summary.branches
                      : [],
                  };
                }
              }
            }
          } catch {
            // Optional local backend unavailable in static deployments
          }
        })();

        // 2. When unfiltered (initial open & page navigation), query ONLY the requested page from PocketBase in parallel
        let pbMcItems: any[] = [];
        let pbMcTotal = 0;
        let pbCentItems: any[] = [];
        let pbCentTotal = 0;

        const pbFilterCombined = branchFilter ? `${bankPbFilter} && (${branchFilter})` : bankPbFilter;
        const pbMcPromise =
          !hasUiFilters && !missingPbMortgageCollections.has('mortgage_cases')
            ? safePbGetPage<any>('mortgage_cases', safePage, safePageSize, {
                filter: pbFilterCombined,
                sort: '-created',
                skipCache: options?.forceRefresh,
              }).then((res) => {
                if (res.missingCollection) missingPbMortgageCollections.add('mortgage_cases');
                pbMcItems = (res.items || [])
                  .map((r) => normalizeMortgageRecord(r, cleanBank))
                  .filter((r) => !isBranchScoped || doesMortgageRecordMatchAssignedBranch(r, effectiveUser));
                pbMcTotal = isBranchScoped ? pbMcItems.length : Number(res.totalItems || 0);
              })
            : Promise.resolve();

        const pbCentPromise =
          !hasUiFilters &&
          !isBranchScoped &&
          isCentenaryTarget &&
          !missingPbMortgageCollections.has('centenary_mortgage_cases')
            ? safePbGetPage<any>('centenary_mortgage_cases', safePage, safePageSize, {
                sort: '-created',
                skipCache: options?.forceRefresh,
              }).then((res) => {
                if (res.missingCollection) missingPbMortgageCollections.add('centenary_mortgage_cases');
                pbCentItems = (res.items || []).map((r) => normalizeMortgageRecord(r, 'Centenary Bank'));
                pbCentTotal = Number(res.totalItems || 0);
              })
            : Promise.resolve();

        await Promise.all([apiPromise, pbMcPromise, pbCentPromise]);

        // Static-only fallback when filters are active and backend API is unreachable
        if (hasUiFilters && !apiOk) {
          const allBankRecords = await this.fetchMortgages(cleanBank, effectiveUser, {
            branchId: effectiveBranchId,
            branchName: effectiveBranchName,
            forceRefresh: options?.forceRefresh,
          });
          const searchQ = (filters?.search || '').trim().toLowerCase();
          const monthQ = (filters?.month || '').trim().toLowerCase();
          const branchQ = (filters?.branch || '').trim().toLowerCase();
          const statusQ = (filters?.status || '').trim().toLowerCase();
          const deptQ = (filters?.department || '').trim();
          const lawyerQ = (filters?.lawyerId || '').trim();

          const filtered = allBankRecords.filter((m: any) => {
            if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(m, effectiveUser)) return false;
            if (searchQ) {
              const hit = [
                m.client_name,
                m.mortgagor_name,
                m.borrower_name,
                m.rim_no,
                m.file_number,
                m.mortgage_no,
                m.title_deed_no,
                m.property_description,
                m.bank_branch_station,
                m.bank_branch,
                m.firm_branch_station,
                m.branch_name,
                m.month_sheet,
                m.comments,
              ].some((v) => String(v || '').toLowerCase().includes(searchQ));
              if (!hit) return false;
            }
            if (monthQ) {
              const ms = String(m.month_sheet || '').toLowerCase();
              const ss = String(m.source_sheet || '').toLowerCase();
              if (!ms.includes(monthQ) && !ms.includes(monthQ.slice(0, 3)) && !ss.includes(monthQ)) {
                return false;
              }
            }
            if (branchQ && branchQ !== 'all') {
              const brText = `${m.bank_branch_station || ''} ${m.bank_branch || ''} ${m.client_branch_location || ''} ${m.branch || ''} ${m.firm_branch_station || ''} ${m.branch_name || ''}`.toLowerCase();
              if (!brText.includes(branchQ)) return false;
            }
            if (statusQ && statusQ !== 'all') {
              if (!String(m.status || '').toLowerCase().includes(statusQ)) return false;
            }
            if (deptQ && deptQ !== 'ALL' && String(m.department || '') !== deptQ) return false;
            if (lawyerQ && lawyerQ !== 'ALL' && String(m.assigned_lawyer_id || '') !== lawyerQ) return false;
            return true;
          });

          const branchSet = new Set<string>();
          const summary = filtered.reduce(
            (acc, row: any) => {
              acc.totalCount += 1;
              acc.totalLoan += Number(row.loan_amount || 0);
              acc.totalDisbursements += Number(row.total_disbursements || 0);
              acc.totalLegalFees += Number(row.legal_fees || 0);
              acc.totalVat += Number(row.vat_18 ?? row.vat ?? 0);
              acc.totalGrandTotal += Number(row.grand_total || 0);
              const bankBr = String(row.bank_branch_station || row.bank_branch || row.branch || '').trim();
              if (bankBr && bankBr !== '-') branchSet.add(bankBr);
              return acc;
            },
            { ...emptySummary }
          );
          summary.branches = isBranchScoped
            ? [assignedBranch.name]
            : Array.from(branchSet).sort((a, b) => a.localeCompare(b));
          const from = (safePage - 1) * safePageSize;
          return {
            data: filtered.slice(from, from + safePageSize),
            count: filtered.length,
            page: safePage,
            pageSize: safePageSize,
            source: 'mortgage_cases',
            summary,
          };
        }

        // Merge paginated slices (when backend API returned cached/filtered page, prefer it and merge latest PB page 1 items)
        const byId = new Map<string, any>();
        const addIfBankMatch = (norm: any) => {
          const cb = String(norm.client_bank_name || '').trim().toLowerCase();
          const bn = String(norm.bank_name || '').trim().toLowerCase();
          if (
            cb !== bankLower &&
            bn !== bankLower &&
            !cb.includes(bankToken.toLowerCase()) &&
            !bn.includes(bankToken.toLowerCase())
          ) {
            return;
          }
          if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(norm, effectiveUser)) return;
          const id = String(norm.id || '').trim();
          if (!id) return;
          const prev = byId.get(id);
          byId.set(id, prev ? normalizeMortgageRecord({ ...prev, ...norm }, cleanBank) : norm);
        };

        if (apiOk && apiRows.length > 0) {
          apiRows.forEach(addIfBankMatch);
          if (!hasUiFilters && safePage === 1) {
            pbMcItems.forEach((item) => {
              if (!byId.has(String(item.id))) addIfBankMatch(item);
            });
            pbCentItems.forEach((item) => {
              if (!byId.has(String(item.id))) addIfBankMatch(item);
            });
          }
        } else {
          pbMcItems.forEach(addIfBankMatch);
          pbCentItems.forEach(addIfBankMatch);
          if (!hasUiFilters && safePage === 1) {
            readLocalMortgages().forEach((row: any) => {
              const norm = normalizeMortgageRecord(row, cleanBank);
              if (norm.id && !byId.has(norm.id)) addIfBankMatch(norm);
            });
          }
        }

        const merged = Array.from(byId.values())
          .sort((a: any, b: any) => {
            const dateDiff = String(b.date_of_receipt || '').localeCompare(String(a.date_of_receipt || ''));
            if (dateDiff !== 0) return dateDiff;
            return String(b.created_at || b.created || '').localeCompare(String(a.created_at || a.created || ''));
          })
          .slice(0, safePageSize);

        const totalCount = apiOk
          ? Math.max(apiTotal, merged.length)
          : Math.max(pbMcTotal, pbCentTotal, merged.length);

        const computedSummary =
          apiSummary ||
          merged.reduce(
            (acc, row: any) => {
              acc.totalCount = totalCount;
              acc.totalLoan += Number(row.loan_amount || 0);
              acc.totalDisbursements += Number(row.total_disbursements || 0);
              acc.totalLegalFees += Number(row.legal_fees || 0);
              acc.totalVat += Number(row.vat_18 ?? row.vat ?? 0);
              acc.totalGrandTotal += Number(row.grand_total || 0);
              const br = String(row.bank_branch_station || row.bank_branch || row.branch || '').trim();
              if (!isBranchScoped && br && br !== '-' && !acc.branches.includes(br)) acc.branches.push(br);
              return acc;
            },
            {
              ...emptySummary,
              totalCount,
              branches: isBranchScoped ? [assignedBranch.name] : ([] as string[]),
            }
          );

        const source: 'mortgage_cases' | 'centenary_mortgage_cases' | 'local' =
          pbMcTotal > 0 || apiOk
            ? 'mortgage_cases'
            : pbCentTotal > 0
            ? 'centenary_mortgage_cases'
            : 'local';

        return {
          data: merged,
          count: totalCount,
          page: safePage,
          pageSize: safePageSize,
          source,
          summary: computedSummary,
        };
      },
      12000,
      options?.forceRefresh
    );
  },

  /**
   * Fetches a paginated slice of Centenary Bank mortgage cases from PocketBase & central backend.
   */
  async fetchCentenaryMortgagesPage(
    page: number = 1,
    pageSize: number = 25,
    filters?: {
      search?: string;
      month?: string;
      branch?: string;
      status?: string;
      department?: string;
      lawyerId?: string;
    },
    options?: { forceRefresh?: boolean; userProfile?: any }
  ): Promise<{
    data: any[];
    count: number;
    page: number;
    pageSize: number;
    source: 'mortgage_cases' | 'centenary_mortgage_cases' | 'local';
  }> {
    const res = await this.fetchBankMortgagesPage('Centenary Bank', page, pageSize, filters, options);
    return {
      data: res.data,
      count: res.count,
      page: res.page,
      pageSize: res.pageSize,
      source: res.source,
    };
  },

  /**
   * Lightweight numeric-only summary + distinct bank branches for Centenary Bank header/KPIs.
   */
  async fetchCentenarySummary(
    filters?: {
      search?: string;
      month?: string;
      branch?: string;
      status?: string;
      department?: string;
      lawyerId?: string;
    },
    options?: { forceRefresh?: boolean; userProfile?: any }
  ): Promise<{
    totalCount: number;
    totalLoan: number;
    totalDisbursements: number;
    totalLegalFees: number;
    totalVat: number;
    totalGrandTotal: number;
    branches: string[];
  }> {
    const res = await this.fetchBankMortgagesPage('Centenary Bank', 1, 25, filters, options);
    return res.summary;
  },

  /**
   * Lazily fetches the complete record for a single mortgage ID.
   */
  async fetchMortgageById(
    id: string,
    fallbackBankName: string = 'Centenary Bank',
    userProfile?: any
  ): Promise<any | null> {
    if (!id) return null;
    const effectiveUser = getEffectiveUser(userProfile);
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    if (isBranchScoped && !hasCachedMortgageViewAccess(effectiveUser)) {
      return null;
    }

    if (isValidRecordId(id)) {
      for (const table of ['mortgage_cases', 'centenary_mortgage_cases'] as const) {
        if (missingPbMortgageCollections.has(table)) continue;
        try {
          const data = await pb.collection(table).getOne(id);
          if (data) {
            const norm = normalizeMortgageRecord(data, fallbackBankName);
            if (!hasEffectiveMortgageBankAccess(effectiveUser, norm.client_bank_name || norm.bank_name || fallbackBankName)) {
              return null;
            }
            if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(norm, effectiveUser)) {
              return null;
            }
            return norm;
          }
        } catch (err: any) {
          if (isMissingCollectionError(err)) {
            missingPbMortgageCollections.add(table);
          }
        }
      }
    }

    const localMatch = readLocalMortgages().find((item: any) => String(item.id) === String(id));
    if (!localMatch) return null;
    const norm = normalizeMortgageRecord(localMatch, fallbackBankName);
    if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(norm, effectiveUser)) {
      return null;
    }
    return norm;
  },

  /**
   * Inserts a new mortgage file, syncing to PocketBase `mortgage_cases`,
   * the firm backend `/api/mortgages`, and browser localStorage cache.
   */
  async insertMortgage(
    payload: any,
    userProfile?: any
  ): Promise<{
    success: boolean;
    data?: any;
    error?: string;
    cloudSaved?: boolean;
    localSaved?: boolean;
    cloudError?: string;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    const isStrictSuper = isStrictSuperAdmin(effectiveUser);
    const isGlobalAdmin = isUserAdmin(effectiveUser);
    const userFirmMeta = resolveBranchMeta(effectiveUser.branchId, effectiveUser.branchName);
    const targetBankName = payload?.bank_name || payload?.client_bank_name || 'Centenary Bank';

    if (isFinanceTrustBank(targetBankName)) {
      return await FtbMortgageService.insertFtbMortgage(payload, effectiveUser);
    }
    if (isOpportunityBank(targetBankName)) {
      return await OpbMortgageService.insertOpbMortgage(payload, effectiveUser);
    }

    if (!canUserAccessMortgageBank(effectiveUser, targetBankName)) {
      const msg =
        isEstherJeanUser(effectiveUser) && !isStrictSuper
          ? 'Restricted: Your account is authorized only for Finance Trust Bank and Opportunity Bank.'
          : 'Restricted: This lending institution (I&M Bank, Bank of Baroda, KCB) is currently limited to Super Admin access.';
      showCleanMessage(msg, 'warning');
      return { success: false, error: msg };
    }

    const rawBankBranch =
      payload?.bank_branch_station ??
      payload?.bankBranchStation ??
      payload?.bank_branch ??
      payload?.client_branch_location ??
      payload?.branch ??
      '';

    const rawFirmBranchName =
      payload?.firm_branch_station || payload?.firmBranchStation || payload?.branch_name || payload?.branchName || '';
    const rawFirmBranchId = payload?.branch_id || payload?.branchId || '';

    const targetFirmMeta =
      rawFirmBranchName || rawFirmBranchId
        ? resolveBranchMeta(rawFirmBranchId || undefined, rawFirmBranchName || undefined)
        : userFirmMeta;

    if (!isGlobalAdmin) {
      if (
        (rawFirmBranchName || rawFirmBranchId) &&
        !canUserModifyMortgage(effectiveUser, {
          branch_id: targetFirmMeta.id,
          firm_branch_station: rawFirmBranchName || targetFirmMeta.name,
          branch_name: rawFirmBranchName || targetFirmMeta.name,
        })
      ) {
        const msg = `Permission Denied: You can only add mortgages belonging to your assigned MK firm branch (${userFirmMeta.name}).`;
        showCleanMessage(msg, 'warning');
        return { success: false, error: msg };
      }
    }

    const validation = validateMortgageRequiredFields(payload);
    if (validation.errors.length > 0) {
      const msg = validation.errors.join(' ');
      return { success: false, error: msg };
    }

    const effectiveFirmName = isGlobalAdmin
      ? rawFirmBranchName || targetFirmMeta.name
      : effectiveUser.branchName || userFirmMeta.name;
    const effectiveFirmId = isGlobalAdmin ? targetFirmMeta.id : userFirmMeta.id;
    const normalizedStatus = normalizeMortgageStatus(payload?.status, Boolean(payload?.date_of_return));

    const effectivePayload = {
      ...payload,
      borrower_name: validation.borrower_name,
      client_name: validation.borrower_name,
      mortgagor_name: validation.borrower_name,
      mortgage_no: validation.mortgage_no,
      rim_no: validation.mortgage_no,
      file_number: String(payload?.file_number || validation.mortgage_no).trim(),
      status: normalizedStatus,
      bank_branch_station: rawBankBranch,
      bank_branch: rawBankBranch,
      client_branch_location: rawBankBranch,
      branch: rawBankBranch,
      firm_branch_station: effectiveFirmName,
      branch_name: effectiveFirmName,
      branch_id: effectiveFirmId,
    };

    let savedRecord: any = null;
    let cloudSaved = false;
    let localSaved = false;
    let lastError: string | undefined;

    // 1. Insert into PocketBase `mortgage_cases`
    try {
      const mcRow = buildMortgageCasesRow(effectivePayload, { includeId: false });
      const { data: mcData, error: mcError } = await safeMortgageTableMutation(
        'mortgage_cases',
        'insert',
        mcRow
      );

      if (mcData && mcData.length > 0) {
        savedRecord = normalizeMortgageRecord({ ...effectivePayload, ...mcData[0] }, String(mcRow.bank_name || ''));
        cloudSaved = true;
      } else if (mcError) {
        lastError = mcError.message;
        console.warn('[MortgageService] mortgage_cases insert notice:', mcError.message);
      }
    } catch (err: any) {
      lastError = err?.message;
    }

    const stableId =
      savedRecord?.id ||
      effectivePayload.id ||
      `mort-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const localBody = normalizeMortgageRecord(
      {
        ...effectivePayload,
        ...(savedRecord || {}),
        id: stableId,
        created_at: savedRecord?.created_at || effectivePayload.created_at || new Date().toISOString(),
      },
      effectivePayload.client_bank_name || effectivePayload.bank_name
    );

    // 2. Persist to central server backend (/api/mortgages) — also mirrors to PocketBase if direct client write failed
    try {
      const authHeaders = await buildMortgageAuthHeaders(effectiveUser);
      const res = await fetch('/api/mortgages', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ ...localBody, _clientCloudSaved: cloudSaved }),
      });

      const contentType = res.headers.get('content-type') || '';
      const json = contentType.includes('application/json') ? await res.json().catch(() => null) : null;

      if (res.ok && json) {
        if (json.data) {
          savedRecord =
            json.cloudSaved || !savedRecord
              ? normalizeMortgageRecord(json.data, localBody.bank_name)
              : savedRecord;
          localSaved = true;
          if (json.cloudSaved) {
            cloudSaved = true;
            lastError = undefined;
          } else if (json.cloudError && !lastError) {
            lastError = json.cloudError;
          }
        }
      } else if (res.status === 400 || res.status === 403) {
        return {
          success: false,
          error: json?.error || `Server rejected mortgage record (HTTP ${res.status}).`,
        };
      } else if (json?.error && !lastError) {
        lastError = json.error;
      }
    } catch (localErr: any) {
      console.warn('[MortgageService] Server save notice:', localErr);
    }

    // 3. Mirror to browser localStorage only when persisted to cloud or server
    if (cloudSaved || localSaved) {
      const mirrored = upsertLocalMortgage(savedRecord || localBody);
      if (mirrored) {
        savedRecord = savedRecord || mirrored;
      }
      invalidateMortgageCache();
      return {
        success: true,
        data: savedRecord,
        cloudSaved,
        localSaved,
        cloudError: cloudSaved ? undefined : lastError,
      };
    }

    return {
      success: false,
      error: lastError || 'Failed to persist mortgage file to the central database.',
    };
  },

  /**
   * Updates an existing mortgage file.
   * Syncs to both mortgage_cases, mortgages, local workstation server, and localStorage with schema-safe retry.
   */
  async updateMortgage(
    id: string,
    updates: any,
    userProfile?: any,
    existingRecord?: any
  ): Promise<{ success: boolean; data?: any; error?: string; cloudSaved?: boolean; cloudError?: string }> {
    const effectiveUser = getEffectiveUser(userProfile);
    const cachedRecord = existingRecord || readLocalMortgages().find((item) => String(item.id) === String(id));
    const existingBankName = cachedRecord?.bank_name || cachedRecord?.client_bank_name;
    const requestedBankName = updates?.bank_name || updates?.client_bank_name;
    if (isFinanceTrustBank(existingBankName) || isFinanceTrustBank(requestedBankName)) {
      return await FtbMortgageService.updateFtbMortgage(id, updates, effectiveUser, cachedRecord);
    }
    if (isOpportunityBank(existingBankName) || isOpportunityBank(requestedBankName)) {
      return await OpbMortgageService.updateOpbMortgage(id, updates, effectiveUser, cachedRecord);
    }
    if (
      !canUserAccessMortgageBank(effectiveUser, existingBankName) ||
      (requestedBankName && !canUserAccessMortgageBank(effectiveUser, requestedBankName))
    ) {
      const msg =
        isEstherJeanUser(effectiveUser) && !isStrictSuperAdmin(effectiveUser)
          ? 'Restricted: Your account is authorized only for Finance Trust Bank and Opportunity Bank.'
          : 'Restricted: This lending institution (I&M Bank, Bank of Baroda, KCB) is currently limited to Super Admin access.';
      showCleanMessage(msg, 'warning');
      return { success: false, error: msg };
    }
    if (!isUserAdmin(effectiveUser)) {
      const cachedRecord = existingRecord || readLocalMortgages().find((item) => String(item.id) === String(id));
      const userBranchName = effectiveUser.branchName || resolveBranchMeta(effectiveUser.branchId, effectiveUser.branchName).name || 'your station';
      if (cachedRecord && !canUserModifyMortgage(effectiveUser, cachedRecord)) {
        const msg = `View-Only Access: You can only edit mortgages belonging to your assigned branch (${userBranchName}).`;
        showCleanMessage(msg, 'warning');
        return { success: false, error: msg };
      }
      const updatesSpecifyFirmBranch = Boolean(
        updates?.firm_branch_station ||
          updates?.firmBranchStation ||
          updates?.branch_name ||
          updates?.branchName ||
          updates?.branch_id ||
          updates?.branchId
      );
      if (updatesSpecifyFirmBranch && !canUserModifyMortgage(effectiveUser, updates)) {
        const msg = `Permission Denied: You cannot reassign or edit a mortgage outside your assigned MK firm branch (${userBranchName}).`;
        showCleanMessage(msg, 'warning');
        return { success: false, error: msg };
      }
    }

    const candidateMergedForValidation = {
      ...(cachedRecord || {}),
      ...updates,
    };
    const updateValidation = validateMortgageRequiredFields(candidateMergedForValidation);
    if (updateValidation.errors.length > 0) {
      return { success: false, error: updateValidation.errors.join(' ') };
    }

    const normalizedUpdates = {
      ...updates,
      borrower_name: updateValidation.borrower_name,
      client_name: updateValidation.borrower_name,
      mortgagor_name: updateValidation.borrower_name,
      mortgage_no: updateValidation.mortgage_no,
      rim_no: updateValidation.mortgage_no,
      file_number: String(updates?.file_number || updateValidation.mortgage_no).trim(),
      status: normalizeMortgageStatus(
        updates?.status ?? cachedRecord?.status,
        Boolean(updates?.date_of_return ?? cachedRecord?.date_of_return)
      ),
    };

    let updatedRecord: any = null;
    let cloudSaved = false;
    let cloudError: string | undefined;
    const isRealUuid = isValidRecordId(String(id));

    // 1. Update PocketBase `mortgage_cases` using live schema fields + full metadata payload
    if (isRealUuid) {
      try {
        const mergedForPb = normalizeMortgageRecord(
          {
            ...(cachedRecord || {}),
            ...normalizedUpdates,
            id,
          },
          normalizedUpdates.client_bank_name || normalizedUpdates.bank_name || cachedRecord?.bank_name
        );
        const mcPayload = buildMortgageCasesRow(mergedForPb, { includeId: false });

        const { data: mcData, error: mcErr } = await safeMortgageTableMutation(
          'mortgage_cases',
          'update',
          mcPayload,
          id
        );

        if (!mcErr && mcData && mcData.length > 0) {
          updatedRecord = normalizeMortgageRecord({ ...mergedForPb, ...mcData[0] }, mergedForPb.bank_name);
          cloudSaved = true;
        } else if (mcErr) {
          cloudError = mcErr.message;
          console.warn('[MortgageService] mortgage_cases update notice:', mcErr.message);
        }
      } catch (e: any) {
        cloudError = e?.message;
        console.warn('[MortgageService] mortgage_cases update exception:', e);
      }
    }

    updates = normalizedUpdates;

    // 3. Update local workstation backend (and upsert via POST if PUT returns 404 for cloud-originating row)
    let localServerSaved = false;
    try {
      const authHeaders = await buildMortgageAuthHeaders(effectiveUser);
      const res = await fetch(`/api/mortgages/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify(updates),
      });

      if (res.ok) {
        const json = await res.json();
        updatedRecord = updatedRecord || json.data;
        localServerSaved = true;
      } else if (res.status === 404) {
        const upsertRes = await fetch('/api/mortgages', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ ...(existingRecord || {}), ...updates, id }),
        });
        if (upsertRes.ok) {
          const json = await upsertRes.json();
          updatedRecord = updatedRecord || json.data;
          localServerSaved = true;
        }
      } else {
        const errJson = await res.json().catch(() => null);
        if (errJson?.error && !cloudSaved) {
          return { success: false, error: errJson.error };
        }
      }
    } catch (localErr) {
      console.warn('[MortgageService] Local update notice:', localErr);
    }

    // 4. Mirror update into browser localStorage (preserving edited fields even if cloud table stripped optional columns)
    const existingLocal = readLocalMortgages().find((item) => String(item.id) === String(id));
    const authoritativeMerged = normalizeMortgageRecord(
      {
        ...(existingRecord || {}),
        ...(existingLocal || {}),
        ...(updatedRecord || {}),
        ...updates,
        id,
      },
      updates.client_bank_name || updates.bank_name || existingRecord?.bank_name
    );
    upsertLocalMortgage(authoritativeMerged);

    if (!cloudSaved && isRealUuid && !localServerSaved) {
      return {
        success: false,
        error: cloudError || 'Could not persist mortgage updates to database.',
      };
    }

    return {
      success: true,
      data: authoritativeMerged,
      cloudSaved,
      cloudError: cloudSaved ? undefined : cloudError,
    };
  },

  /**
   * Deletes a mortgage file.
   */
  async deleteMortgage(id: string, userProfile?: any, existingRecord?: any): Promise<boolean> {
    const effectiveUser = getEffectiveUser(userProfile);
    const targetRecord = existingRecord || readLocalMortgages().find((item) => String(item.id) === String(id));
    if (isFinanceTrustBank(targetRecord?.bank_name || targetRecord?.client_bank_name)) {
      return await FtbMortgageService.deleteFtbMortgage(id, effectiveUser, targetRecord);
    }
    if (isOpportunityBank(targetRecord?.bank_name || targetRecord?.client_bank_name)) {
      return await OpbMortgageService.deleteOpbMortgage(id, effectiveUser, targetRecord);
    }
    if (!canUserAccessMortgageBank(effectiveUser, targetRecord?.bank_name || targetRecord?.client_bank_name)) {
      showCleanMessage(
        isEstherJeanUser(effectiveUser) && !isStrictSuperAdmin(effectiveUser)
          ? 'Restricted: Your account is authorized only for Finance Trust Bank and Opportunity Bank.'
          : 'Restricted: This lending institution (I&M Bank, Bank of Baroda, KCB) is currently limited to Super Admin access.',
        'warning'
      );
      return false;
    }
    if (!isUserAdmin(effectiveUser)) {
      const userBranchName = effectiveUser.branchName || resolveBranchMeta(effectiveUser.branchId, effectiveUser.branchName).name || 'your station';
      if (!targetRecord || !canUserModifyMortgage(effectiveUser, targetRecord)) {
        showCleanMessage(
          `View-Only Access: You can only delete mortgages belonging to your assigned branch (${userBranchName}).`,
          'warning'
        );
        return false;
      }
    }
    if (isValidRecordId(String(id))) {
      for (const table of ['mortgage_cases'] as const) {
        if (missingPbMortgageCollections.has(table)) continue;
        try {
          await pb.collection(table).delete(id);
        } catch (err: any) {
          if (isMissingCollectionError(err)) {
            missingPbMortgageCollections.add(table);
          }
        }
      }
    }

    invalidateMortgageCache();
    deleteLocalMortgage(id);

    try {
      const authHeaders = await buildMortgageAuthHeaders(effectiveUser);
      await fetch(`/api/mortgages/${id}`, { method: 'DELETE', headers: authHeaders });
      return true;
    } catch {
      return true;
    }
  },

  /**
   * Batch appends records into `mortgage_cases` (and local/workstation storage)
   * without deleting or wiping existing records.
   */
  async batchInsertCentenaryCases(
    records: any[],
    _chunkSize: number = 50,
    userProfile?: any,
    userPermissions?: any
  ): Promise<{ success: boolean; insertedCount: number; error?: string }> {
    const res = await this.importExcelMortgages(records, 'Centenary Bank', undefined, userProfile, userPermissions);
    return {
      success: res.success,
      insertedCount: res.count,
      error: res.error,
    };
  },
};

if (typeof window !== 'undefined') {
  (window as any).MortgageService = MortgageService;
}

export default MortgageService;
