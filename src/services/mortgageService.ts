import * as XLSX from 'xlsx';
import {
  pb,
  getPbAuthToken,
  isValidPocketBaseId,
  escapePbFilterValue,
  isMissingCollectionError,
  formatPocketBaseError,
  safePbGetFullList,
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
  resolveBranchMeta,
} from '../lib/supabase';
import { isSuperAdminOnlyBank } from '../components/mortgages/banks/bankConfigs';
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

function invalidateMortgageCache(): void {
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
      `firm_branch_station~"${safeCity}"`,
      `branch_name~"${safeCity}"`,
      `bank_branch_station~"${safeCity}"`,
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
  const canSeeRestricted = isStrictSuperAdmin(getEffectiveUser(userProfile));
  return canSeeRestricted ? DEFAULT_BANKS : DEFAULT_BANKS.filter((b) => !isSuperAdminOnlyBank(b));
};

export const isCentenaryBankName = (bank?: string | null): boolean =>
  String(bank || '').trim().toLowerCase() === 'centenary bank';

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export const MORTGAGE_RLS_FIX_SQL = `-- Run once in Supabase SQL Editor to enable direct cloud saves on mortgage_cases & mortgages
ALTER TABLE IF EXISTS public.mortgage_cases ADD COLUMN IF NOT EXISTS bank_branch_station TEXT;
ALTER TABLE IF EXISTS public.mortgage_cases ADD COLUMN IF NOT EXISTS firm_branch_station TEXT;
ALTER TABLE IF EXISTS public.mortgage_cases ADD COLUMN IF NOT EXISTS branch_id TEXT;
ALTER TABLE IF EXISTS public.mortgage_cases ADD COLUMN IF NOT EXISTS branch_name TEXT;

ALTER TABLE IF EXISTS public.mortgages ADD COLUMN IF NOT EXISTS bank_branch_station TEXT;
ALTER TABLE IF EXISTS public.mortgages ADD COLUMN IF NOT EXISTS firm_branch_station TEXT;
ALTER TABLE IF EXISTS public.mortgages ADD COLUMN IF NOT EXISTS branch_id TEXT;
ALTER TABLE IF EXISTS public.mortgages ADD COLUMN IF NOT EXISTS branch_name TEXT;

DROP POLICY IF EXISTS "Admin and Finance insert policy on mortgage_cases" ON public.mortgage_cases;
DROP POLICY IF EXISTS "Allow authenticated write on mortgage_cases" ON public.mortgage_cases;
DROP POLICY IF EXISTS "Allow public write on mortgage_cases" ON public.mortgage_cases;
CREATE POLICY "Allow authenticated write on mortgage_cases"
  ON public.mortgage_cases FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Allow public write on mortgage_cases"
  ON public.mortgage_cases FOR ALL TO anon USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow authenticated write on mortgages" ON public.mortgages;
DROP POLICY IF EXISTS "Allow public write on mortgages" ON public.mortgages;
CREATE POLICY "Allow authenticated write on mortgages"
  ON public.mortgages FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Allow public write on mortgages"
  ON public.mortgages FOR ALL TO anon USING (true) WITH CHECK (true);

NOTIFY pgrst, 'reload schema';`;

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
      'borrowers',
      'mortgagor',
      'mortgagor name',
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
          'Mortgagor',
          'Mortgagor Name',
          'Customer Name',
          'Applicant',
          'Applicant Name',
        ],
        ['mortgagor', 'borrower', 'client name']
      );
      if (!rawName || String(rawName).trim() === '') continue;

      const clientName = String(rawName).trim();
      // Skip summary / total rows
      if (/^(total|grand total|sub ?total|totals)$/i.test(clientName)) continue;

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
      const rimVal = getVal(
        ['RIM NO', 'RIM NO.', 'RIM Number', 'RIM #', 'RIM', 'rim_no', 'File No', 'File Number', 'CIF'],
        ['rim']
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
      const dateReceipt = parseExcelDate(
        getVal(['Date of Receipt', 'date_of_receipt', 'Date Received', 'Receipt Date', 'Date'], ['receipt'])
      );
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

      const rawTotalDisb = getVal(['Total Disbursements', 'total_disbursements', 'Total Disb', 'Disbursements'], ['disbursement']);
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

      allRecords.push({
        bank_name: options.bankName,
        client_bank_name: options.bankName,
        record_year: options.recordYear,
        month_sheet: options.monthSheet,
        source_sheet: sheetName,
        date_of_receipt: dateReceipt || null,
        bank_branch_station: bankBranchStr,
        bank_branch: bankBranchStr,
        branch: bankBranchStr,
        client_branch_location: bankBranchStr,
        firm_branch_station: rawFirmBranchStr || firmBranchMeta?.name || '',
        branch_name: rawFirmBranchStr || firmBranchMeta?.name || '',
        branch_id: firmBranchMeta?.id || rawFirmBranchId || '',
        client_name: clientName,
        mortgagor_name: clientName,
        name: clientName,
        rim_no: rimVal ? String(rimVal).trim() : '',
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
        status: dateReturn ? 'Completed / Cleared' : 'Active / Processing',
        department: 'Banking & Securities',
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
 * Builds a clean payload matching the exact columns of live `public.mortgage_cases`
 * so PostgREST never rejects inserts/updates with PGRST204 unknown column errors.
 * Keeps `bank_branch_station` (bank handling branch) and `firm_branch_station` / `branch_id` (MK office) strictly separate.
 */
export const buildMortgageCasesRow = (r: any, options?: { includeId?: boolean }) => {
  const resolvedBankName = r.bank_name || r.client_bank_name || 'Centenary Bank';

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
    bank_name: resolvedBankName,
    client_bank_name: r.client_bank_name || r.bank_name || 'Centenary Bank',
    record_year: r.record_year ? parseInt(String(r.record_year), 10) : new Date().getFullYear(),
    month_sheet: r.month_sheet || MONTHS[new Date().getMonth()],
    source_sheet: r.source_sheet || 'Tracker Entry',
    date_of_receipt: r.date_of_receipt || new Date().toISOString().slice(0, 10),
    bank_branch_station: bankBranchVal,
    branch: bankBranchVal,
    client_branch_location: bankBranchVal,
    firm_branch_station: resolvedFirmName,
    branch_name: resolvedFirmName,
    branch_id: resolvedFirmId,
    client_name: r.client_name || r.mortgagor_name || r.borrower_name || r.name || '',
    mortgagor_name: r.mortgagor_name || r.client_name || r.borrower_name || r.name || '',
    rim_no: r.rim_no || r.file_number || '',
    property_description: r.property_description || r.description || '',
    loan_amount: Number(r.loan_amount) || 0,
    stamp_duty: Number(r.stamp_duty) || 0,
    extra_copies: Number(r.extra_copies) || 0,
    registration_fee: Number(r.registration_fee ?? r.registration ?? 0),
    other_fees: Number(r.other_fees ?? r.other ?? 0),
    other_disbursements: Number(r.other_disbursements ?? r.other_fees ?? r.other ?? 0),
    bank_charges: Number(r.bank_charges) || 0,
    transport: Number(r.transport) || 0,
    linkage_fees: Number(r.linkage_fees) || 0,
    search_fee: Number(r.search_fee) || 0,
    valuation_fee: Number(r.valuation_fee) || 0,
    courier_fee: Number(r.courier_fee) || 0,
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
    status: r.status || (r.date_of_return ? 'Completed / Cleared' : 'Active / Processing'),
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
    mortgagor_name: r.mortgagor_name || r.client_name || r.borrower_name || r.name || '',
    rim_no: r.rim_no || r.file_number || '',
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
    status: r.status || (r.date_of_return ? 'Completed / Cleared' : 'Active / Processing'),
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
 * Executes insert/upsert/update mutations against a PocketBase mortgage collection.
 */
async function safeMortgageTableMutation(
  table: 'mortgage_cases' | 'mortgages',
  operation: 'insert' | 'upsert' | 'update',
  payloadOrRows: Record<string, any> | Record<string, any>[],
  matchId?: string
): Promise<{ data: any[] | null; error: any; strippedColumns: string[] }> {
  if (missingPbMortgageCollections.has(table)) {
    return { data: null, error: { message: `Collection ${table} not found`, status: 404 }, strippedColumns: [] };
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
  let lastError: any = null;

  for (const row of rows) {
    try {
      if (operation === 'update' && matchId) {
        const updateBody = { ...row };
        delete updateBody.id;
        const updated = await pb.collection(table).update(matchId, updateBody);
        results.push(updated);
      } else if (operation === 'upsert' && row.id && isValidRecordId(String(row.id))) {
        const targetId = String(row.id);
        const updateBody = { ...row };
        delete updateBody.id;
        try {
          const updated = await pb.collection(table).update(targetId, updateBody);
          results.push(updated);
        } catch (updErr: any) {
          if (Number(updErr?.status) === 404 && !isMissingCollectionError(updErr)) {
            const created = await pb.collection(table).create(updateBody);
            results.push(created);
          } else {
            throw updErr;
          }
        }
      } else {
        const insertBody = { ...row };
        if (!insertBody.id || !isValidRecordId(String(insertBody.id))) {
          delete insertBody.id;
        }
        const created = await pb.collection(table).create(insertBody);
        results.push(created);
      }
    } catch (err: any) {
      if (isMissingCollectionError(err)) {
        missingPbMortgageCollections.add(table);
        return { data: null, error: err, strippedColumns: [] };
      }
      lastError = { message: formatPocketBaseError(err, 'PocketBase mortgage write failed'), raw: err };
    }
  }

  if (results.length > 0) {
    invalidateMortgageCache();
    return { data: results, error: lastError, strippedColumns: [] };
  }
  return { data: null, error: lastError, strippedColumns: [] };
}

const normalizeMortgageRecord = (row: any, fallbackBankName?: string) => {
  const bankSpecificMeta =
    row?.bank_specific_data && typeof row.bank_specific_data === 'object' ? row.bank_specific_data : {};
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

  const mergedWithSpecifics = {
    ...bankSpecificMeta,
    ...row,
  };

  return {
    ...mergedWithSpecifics,
    id: row.id || `mc-${row.rim_no || Math.random()}`,
    client_bank_name: row.client_bank_name || row.bank_name || fallbackBankName || 'Centenary Bank',
    bank_name: row.bank_name || row.client_bank_name || fallbackBankName || 'Centenary Bank',
    date_of_receipt: row.date_of_receipt || null,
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
    file_number: row.file_number || row.rim_no || '',
    rim_no: row.rim_no || row.file_number || '',
    property_description:
      row.property_description ||
      row.description ||
      row.property ||
      row.security_description ||
      row.particulars ||
      row.title_deed_no ||
      '',
    description:
      row.description ||
      row.property_description ||
      row.property ||
      row.security_description ||
      row.particulars ||
      '',
    loan_amount: Number(row.loan_amount || 0),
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
    record_year: row.record_year || new Date().getFullYear(),
    month_sheet: row.month_sheet || '',
    status: row.status || (row.date_of_return ? 'Completed / Cleared' : 'Active / Processing'),
    department: row.department || 'Banking & Securities',
    created_at: row.created_at,
  };
};

/**
 * MortgageService:
 * Unified, resilient service supporting both Supabase PostgreSQL cloud database
 * and local workstation multi-computer sync with zero unhandled PGRST205 errors.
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
  ): Promise<{ success: boolean; count: number; error?: string; cloudSaved?: boolean; cloudError?: string }> {
    try {
      const effectiveUser = getEffectiveUser(userProfile);
      const isStrictSuper = isStrictSuperAdmin(effectiveUser);
      if (!canUserImportMortgages(effectiveUser, userPermissions)) {
        const msg =
          'Permission Denied: Bulk Excel mortgage import requires a Super Admin role or explicit can_import_mortgages permission.';
        showCleanMessage(msg, 'warning');
        return { success: false, count: 0, error: msg };
      }

      if (
        !isStrictSuper &&
        (isSuperAdminOnlyBank(bankName) ||
          (Array.isArray(records) &&
            records.some((r) => isSuperAdminOnlyBank(r?.bank_name || r?.client_bank_name))))
      ) {
        const msg =
          'Restricted: Importing mortgages for I&M Bank, Bank of Baroda, or KCB is currently limited to Super Admin users.';
        showCleanMessage(msg, 'warning');
        return { success: false, count: 0, error: msg };
      }

      if (!records || records.length === 0) {
        return { success: false, count: 0, error: 'No valid mortgage rows found to import.' };
      }

      if (onProgress) onProgress(`Appending ${records.length} records to ${bankName}...`);

      const defaultFirmMeta = resolveBranchMeta(effectiveUser.branchId, effectiveUser.branchName);

      const preparedRecords = records.map((r, idx) => {
        const targetRecBank = r.bank_name || r.client_bank_name || bankName;
        const rowFirmName =
          r.firm_branch_station || r.firmBranchStation || r.branch_name || r.branchName || defaultFirmMeta.name;
        const rowFirmId = r.branch_id || r.branchId || defaultFirmMeta.id;
        const firmMeta = resolveBranchMeta(rowFirmId, rowFirmName);
        const normalized = normalizeMortgageRecord(
          {
            ...r,
            firm_branch_station: rowFirmName || firmMeta?.name || '',
            branch_name: rowFirmName || firmMeta?.name || '',
            branch_id: firmMeta?.id || '',
          },
          targetRecBank
        );
        const hasRealId = Boolean(r.id && isValidRecordId(String(r.id)));
        return {
          ...normalized,
          id: hasRealId ? String(r.id) : `mort-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          _hasUuid: hasRealId,
        };
      });

      let cloudSaved = false;
      let cloudError: string | undefined;
      const persistedRecords: any[] = [];

      const chunkSize = 50;
      for (let i = 0; i < preparedRecords.length; i += chunkSize) {
        const rawChunk = preparedRecords.slice(i, i + chunkSize);
        const batchIndex = Math.floor(i / chunkSize) + 1;
        const totalBatches = Math.ceil(preparedRecords.length / chunkSize);
        if (onProgress) {
          onProgress(
            `Importing batch ${batchIndex} of ${totalBatches} (${Math.min(i + chunkSize, preparedRecords.length)}/${preparedRecords.length})...`
          );
        }

        const chunkWithUuid = rawChunk.filter((r) => r._hasUuid);
        const chunkToInsert = rawChunk.filter((r) => !r._hasUuid);
        const cloudReturnedForChunk: any[] = [];

        if (chunkWithUuid.length > 0) {
          const upsertPayload = chunkWithUuid.map((r) => buildMortgageCasesRow(r, { includeId: true }));
          const { data: upsertedData, error: upsertErr } = await safeMortgageTableMutation(
            'mortgage_cases',
            'upsert',
            upsertPayload
          );

          if (!upsertErr) {
            cloudSaved = true;
            if (Array.isArray(upsertedData)) {
              cloudReturnedForChunk.push(
                ...upsertedData.map((row, idx) =>
                  normalizeMortgageRecord({ ...(chunkWithUuid[idx] || {}), ...row }, bankName)
                )
              );
            }
          } else {
            cloudError = upsertErr.message;
            console.warn('mortgage_cases batch upsert warning:', upsertErr.message);
            // Row-by-row fallback so valid rows still persist
            for (const singleItem of chunkWithUuid) {
              const singleRow = buildMortgageCasesRow(singleItem, { includeId: true });
              const singleRes = await safeMortgageTableMutation('mortgage_cases', 'upsert', singleRow);
              if (!singleRes.error && singleRes.data?.length) {
                cloudSaved = true;
                cloudReturnedForChunk.push(normalizeMortgageRecord({ ...singleItem, ...singleRes.data[0] }, bankName));
              }
            }
          }
        }

        if (chunkToInsert.length > 0) {
          const insertPayload = chunkToInsert.map((r) => buildMortgageCasesRow(r, { includeId: false }));
          const { data: insertedData, error: insertErr } = await safeMortgageTableMutation(
            'mortgage_cases',
            'insert',
            insertPayload
          );

          if (!insertErr) {
            cloudSaved = true;
            if (Array.isArray(insertedData)) {
              cloudReturnedForChunk.push(
                ...insertedData.map((row, idx) =>
                  normalizeMortgageRecord({ ...(chunkToInsert[idx] || {}), ...row }, bankName)
                )
              );
            }
          } else {
            cloudError = insertErr.message;
            console.warn('mortgage_cases batch insert warning:', insertErr.message);
            // Row-by-row fallback so valid rows still persist
            for (const singleItem of chunkToInsert) {
              const singleRow = buildMortgageCasesRow(singleItem, { includeId: false });
              const singleRes = await safeMortgageTableMutation('mortgage_cases', 'insert', singleRow);
              if (!singleRes.error && singleRes.data?.length) {
                cloudSaved = true;
                cloudReturnedForChunk.push(normalizeMortgageRecord({ ...singleItem, ...singleRes.data[0] }, bankName));
              }
            }
          }
        }

        if (cloudReturnedForChunk.length > 0) {
          persistedRecords.push(...cloudReturnedForChunk);
        } else {
          persistedRecords.push(
            ...rawChunk.map(({ _hasUuid, ...clean }) => clean)
          );
        }
      }

      // Persist additively to central workstation server (merge by id without wiping existing rows)
      try {
        const authHeaders = await buildMortgageAuthHeaders(effectiveUser);
        const apiBatchRes = await fetch('/api/mortgages/batch', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ records: persistedRecords, bank_name: bankName }),
        });
        if (!apiBatchRes.ok) {
          const apiErrJson = await apiBatchRes.json().catch(() => null);
          if (apiBatchRes.status === 401 || apiBatchRes.status === 403) {
            return {
              success: false,
              count: 0,
              error:
                apiErrJson?.error ||
                'Forbidden: Bulk Excel mortgage import requires a Super Admin role or explicit can_import_mortgages permission.',
            };
          }
          console.warn('[MortgageService] /api/mortgages/batch warning:', apiErrJson?.error || apiBatchRes.status);
        }
      } catch (apiBatchErr) {
        console.warn('[MortgageService] /api/mortgages/batch network warning:', apiBatchErr);
      }

      // Mirror additively to browser localStorage so records survive server restarts / static mode
      upsertLocalMortgagesBatch(persistedRecords);
      invalidateMortgageCache();

      return {
        success: true,
        count: persistedRecords.length,
        cloudSaved,
        cloudError: cloudSaved ? undefined : cloudError,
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
   * and batch inserting into Supabase in chunks of 50.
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
      if (!isStrictSuperAdmin(effectiveUser) && isSuperAdminOnlyBank(bankName)) {
        const msg =
          'Restricted: Importing mortgages for I&M Bank, Bank of Baroda, or KCB is currently limited to Super Admin users.';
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
    const canSeeRestrictedBanks = isStrictSuperAdmin(getEffectiveUser(userProfile));
    const visibleBanks = canSeeRestrictedBanks
      ? DEFAULT_BANKS
      : DEFAULT_BANKS.filter((b) => !isSuperAdminOnlyBank(b));
    const branchFilter = buildMortgageBranchFilter(options?.branchId, options?.branchName);
    const cacheKey = `mortgage:summaries:${year}:${canSeeRestrictedBanks}:${branchFilter || 'all'}`;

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

        // 1. Query PocketBase `mortgage_cases` (with compact field projection & paginated batches)
        try {
          if (!missingPbMortgageCollections.has('mortgage_cases')) {
            const mcRes = await safePbGetFullList<any>('mortgage_cases', {
              sort: '-created',
              pageSize: 150,
              fields: 'id,bank_name,client_bank_name,loan_amount,record_year,branch_id,branch_name,firm_branch_station,bank_branch_station',
              ...(branchFilter ? { filter: branchFilter } : {}),
              skipCache: options?.forceRefresh,
            });
            if (mcRes.missingCollection) missingPbMortgageCollections.add('mortgage_cases');
            if (Array.isArray(mcRes.data) && mcRes.data.length > 0) {
              mcRes.data.forEach((item) => {
                if (item.record_year && Number(item.record_year) !== year) return;
                const bank = item.bank_name || item.client_bank_name || 'Centenary Bank';
                if (!canSeeRestrictedBanks && isSuperAdminOnlyBank(bank)) return;
                if (item.id && seenIds.has(String(item.id))) return;
                if (item.id) seenIds.add(String(item.id));
                if (!grouped[bank]) grouped[bank] = { count: 0, totalLoan: 0 };
                grouped[bank].count += 1;
                grouped[bank].totalLoan += Number(item.loan_amount || 0);
              });
            }
          }
        } catch (e: any) {
          console.info('[MortgageService] PocketBase summary notice:', e?.message);
        }

        // 2. Merge local server API (/api/mortgages) deduplicating by id
        try {
          const authHeaders = await buildMortgageAuthHeaders(userProfile);
          const res = await fetch(`/api/mortgages?record_year=${year}`, { headers: authHeaders });
          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('application/json')) {
            const json = await res.json();
            if (json.data && Array.isArray(json.data)) {
              json.data.forEach((item: any) => {
                const bank = item.client_bank_name || item.bank_name || 'Centenary Bank';
                if (!canSeeRestrictedBanks && isSuperAdminOnlyBank(bank)) return;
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
        readLocalMortgages().forEach((item: any) => {
          if (item.record_year && Number(item.record_year) !== year) return;
          const bank = item.client_bank_name || item.bank_name || 'Centenary Bank';
          if (!canSeeRestrictedBanks && isSuperAdminOnlyBank(bank)) return;
          if (item.id && seenIds.has(String(item.id))) return;
          if (item.id) seenIds.add(String(item.id));
          if (!grouped[bank]) grouped[bank] = { count: 0, totalLoan: 0 };
          grouped[bank].count += 1;
          grouped[bank].totalLoan += Number(item.loan_amount || 0);
        });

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
  async fetchAllMortgages(
    userProfile?: any,
    options?: { branchId?: string; branchName?: string; forceRefresh?: boolean }
  ): Promise<any[]> {
    const canSeeRestrictedBanks = isStrictSuperAdmin(getEffectiveUser(userProfile));
    const branchFilter = buildMortgageBranchFilter(options?.branchId, options?.branchName);
    const cacheKey = `mortgage:all:${canSeeRestrictedBanks}:${branchFilter || 'all'}`;

    return cachedPbRequest(
      cacheKey,
      async () => {
        const combined: any[] = [];
        const indexById = new Map<string, number>();

        const mergeRecord = (normalized: any, preferNewerLocal = false) => {
          const recBank = normalized.client_bank_name || normalized.bank_name || '';
          if (!canSeeRestrictedBanks && isSuperAdminOnlyBank(recBank)) return;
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
          const mcRes = await safePbGetFullList<any>('mortgage_cases', {
            sort: '-created',
            pageSize: 150,
            ...(branchFilter ? { filter: branchFilter } : {}),
            skipCache: options?.forceRefresh,
          });
          if (mcRes.missingCollection) missingPbMortgageCollections.add('mortgage_cases');
          if (Array.isArray(mcRes.data) && mcRes.data.length > 0) {
            mcRes.data.forEach((row) => {
              const bank = row.bank_name || row.client_bank_name || 'Centenary Bank';
              if (!canSeeRestrictedBanks && isSuperAdminOnlyBank(bank)) return;
              mergeRecord(normalizeMortgageRecord(row, bank), false);
            });
          }
        }

        try {
          const authHeaders = await buildMortgageAuthHeaders(userProfile);
          const res = await fetch('/api/mortgages', { headers: authHeaders });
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

        return combined;
      },
      15000,
      options?.forceRefresh
    );
  },

  /**
   * Fetches mortgage registers for a specific bank from PocketBase `mortgage_cases`, local API, and localStorage.
   */
  async fetchMortgages(
    bankName: string,
    userProfile?: any,
    options?: { branchId?: string; branchName?: string; forceRefresh?: boolean }
  ): Promise<any[]> {
    const canSeeRestrictedBanks = isStrictSuperAdmin(getEffectiveUser(userProfile));
    if (!canSeeRestrictedBanks && isSuperAdminOnlyBank(bankName)) {
      return [];
    }

    const safeBank = escapePbFilterValue(bankName.replace(/[,()]/g, '').trim());
    const branchFilter = buildMortgageBranchFilter(options?.branchId, options?.branchName);
    const cacheKey = `mortgage:bank:${safeBank.toLowerCase()}:${canSeeRestrictedBanks}:${branchFilter || 'all'}`;

    return cachedPbRequest(
      cacheKey,
      async () => {
        const combined: any[] = [];
        const indexById = new Map<string, number>();

        const mergeRecord = (normalized: any, preferNewerLocal = false) => {
          const id = String(normalized.id);
          const existingIdx = indexById.get(id);
          if (existingIdx === undefined) {
            indexById.set(id, combined.length);
            combined.push(normalized);
            return;
          }
          const existing = combined[existingIdx];
          if (!preferNewerLocal) {
            combined[existingIdx] = normalizeMortgageRecord({ ...normalized, ...existing }, bankName);
            return;
          }
          const existingTime = existing.updated_at ? new Date(existing.updated_at).getTime() : 0;
          const incomingTime = normalized.updated_at ? new Date(normalized.updated_at).getTime() : 0;
          if (incomingTime > 0 && incomingTime >= existingTime) {
            combined[existingIdx] = normalizeMortgageRecord({ ...existing, ...normalized }, bankName);
          } else {
            combined[existingIdx] = normalizeMortgageRecord({ ...normalized, ...existing }, bankName);
          }
        };

        // 1. Query PocketBase `mortgage_cases` (with paginated pageSize, no nonexistent `mortgages` 404s)
        if (!missingPbMortgageCollections.has('mortgage_cases')) {
          const bankClause = `(bank_name~"${safeBank}" || client_bank_name~"${safeBank}")`;
          const combinedFilter = branchFilter ? `${bankClause} && ${branchFilter}` : bankClause;
          const mcRes = await safePbGetFullList<any>('mortgage_cases', {
            filter: combinedFilter,
            sort: '-created',
            pageSize: 150,
            skipCache: options?.forceRefresh,
          });
          if (mcRes.missingCollection) missingPbMortgageCollections.add('mortgage_cases');
          if (Array.isArray(mcRes.data) && mcRes.data.length > 0) {
            mcRes.data.forEach((row) => {
              mergeRecord(normalizeMortgageRecord(row, bankName), false);
            });
          }
        }

        // 2. Fallback / dual-sync merge from local workstation backend (/api/mortgages)
        try {
          const authHeaders = await buildMortgageAuthHeaders(userProfile);
          const res = await fetch(`/api/mortgages?client_bank_name=${encodeURIComponent(bankName)}`, {
            headers: authHeaders,
          });
          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('application/json')) {
            const json = await res.json();
            if (json.data && Array.isArray(json.data)) {
              json.data.forEach((row: any) => {
                mergeRecord(normalizeMortgageRecord(row, bankName), true);
              });
            }
          }
        } catch {}

        // 3. Merge browser localStorage mirror filtered by bankName
        const targetBankLower = bankName.trim().toLowerCase();
        readLocalMortgages().forEach((row: any) => {
          const cb = String(row.client_bank_name || '').trim().toLowerCase();
          const bn = String(row.bank_name || '').trim().toLowerCase();
          if (
            cb === targetBankLower ||
            bn === targetBankLower ||
            cb.includes(targetBankLower) ||
            bn.includes(targetBankLower)
          ) {
            mergeRecord(normalizeMortgageRecord(row, bankName), true);
          }
        });

        return combined;
      },
      12000,
      options?.forceRefresh
    );
  },

  /**
   * Fetches a paginated slice of Centenary Bank mortgage cases from PocketBase.
   */
  async fetchCentenaryMortgagesPage(
    page: number = 1,
    pageSize: number = 25,
    filters?: {
      search?: string;
      month?: string;
      branch?: string;
      status?: string;
    }
  ): Promise<{
    data: any[];
    count: number;
    page: number;
    pageSize: number;
    source: 'mortgage_cases' | 'centenary_mortgage_cases' | 'local';
  }> {
    const safePage = Math.max(1, Math.floor(Number(page) || 1));
    const safePageSize = Math.max(1, Math.min(100, Math.floor(Number(pageSize) || 25)));
    const from = (safePage - 1) * safePageSize;
    const to = from + safePageSize - 1;

    const searchQ = (filters?.search || '').trim();
    const monthQ = (filters?.month || '').trim();
    const branchQ = (filters?.branch || '').trim();
    const statusQ = (filters?.status || '').trim();

    const buildPbFilter = (table: 'mortgage_cases' | 'centenary_mortgage_cases'): string => {
      const clauses: string[] = [];
      if (table === 'mortgage_cases') {
        clauses.push('(bank_name~"Centenary" || client_bank_name~"Centenary")');
      }
      if (searchQ) {
        const clean = escapePbFilterValue(searchQ.replace(/[,()]/g, '').trim());
        if (clean) {
          if (table === 'mortgage_cases') {
            clauses.push(
              `(client_name~"${clean}" || mortgagor_name~"${clean}" || rim_no~"${clean}" || branch~"${clean}" || client_branch_location~"${clean}")`
            );
          } else {
            clauses.push(`(client_name~"${clean}" || rim_no~"${clean}" || branch~"${clean}")`);
          }
        }
      }
      if (monthQ && table === 'mortgage_cases') {
        const cleanMonth = escapePbFilterValue(monthQ.replace(/[,()]/g, '').trim());
        const shortMonth = escapePbFilterValue(cleanMonth.slice(0, 3));
        clauses.push(`(month_sheet~"${cleanMonth}" || month_sheet~"${shortMonth}" || source_sheet~"${cleanMonth}")`);
      }
      if (branchQ && branchQ !== 'ALL') {
        const cleanBranch = escapePbFilterValue(branchQ.replace(/[,()]/g, '').trim());
        if (cleanBranch) {
          if (table === 'mortgage_cases') {
            clauses.push(`(branch~"${cleanBranch}" || client_branch_location~"${cleanBranch}")`);
          } else {
            clauses.push(`branch~"${cleanBranch}"`);
          }
        }
      }
      if (statusQ && statusQ !== 'ALL' && table === 'mortgage_cases') {
        clauses.push(`status~"${escapePbFilterValue(statusQ)}"`);
      }
      return clauses.join(' && ');
    };

    const pageCacheKey = `mortgage:centenary:page:${safePage}:${safePageSize}:${searchQ}:${monthQ}:${branchQ}:${statusQ}`;
    return cachedPbRequest(pageCacheKey, async () => {
    if (!missingPbMortgageCollections.has('mortgage_cases')) {
      try {
        const filterStr = buildPbFilter('mortgage_cases');
        const listRes = await pb.collection('mortgage_cases').getList(safePage, safePageSize, {
          filter: filterStr || undefined,
          sort: '-date_of_receipt,-created',
          requestKey: null,
        });
        if (listRes.totalItems > 0 || searchQ || monthQ || (branchQ && branchQ !== 'ALL') || (statusQ && statusQ !== 'ALL')) {
          const normalized = (listRes.items || []).map((row: any) => ({
            ...normalizeMortgageRecord(row, 'Centenary Bank'),
            _isLightweightSummary: true,
          }));
          return {
            data: normalized,
            count: listRes.totalItems || normalized.length,
            page: safePage,
            pageSize: safePageSize,
            source: 'mortgage_cases',
          };
        }
      } catch (err: any) {
        if (isMissingCollectionError(err)) missingPbMortgageCollections.add('mortgage_cases');
      }
    }

    if (!missingPbMortgageCollections.has('centenary_mortgage_cases')) {
      try {
        const filterStr = buildPbFilter('centenary_mortgage_cases');
        const listRes = await pb.collection('centenary_mortgage_cases').getList(safePage, safePageSize, {
          filter: filterStr || undefined,
          sort: '-date_of_receipt,-created',
          requestKey: null,
        });
        if (listRes.totalItems > 0) {
          const normalized = (listRes.items || []).map((row: any) => ({
            ...normalizeMortgageRecord(row, 'Centenary Bank'),
            _isLightweightSummary: true,
          }));
          return {
            data: normalized,
            count: listRes.totalItems || normalized.length,
            page: safePage,
            pageSize: safePageSize,
            source: 'centenary_mortgage_cases',
          };
        }
      } catch (err: any) {
        if (isMissingCollectionError(err)) missingPbMortgageCollections.add('centenary_mortgage_cases');
      }
    }

    const localRows = readLocalMortgages()
      .filter((row: any) => isCentenaryBankName(row.client_bank_name || row.bank_name || 'Centenary Bank'))
      .map((row: any) => normalizeMortgageRecord(row, 'Centenary Bank'))
      .filter((m: any) => {
        if (searchQ) {
          const q = searchQ.toLowerCase();
          const hit =
            m.client_name?.toLowerCase().includes(q) ||
            m.rim_no?.toLowerCase().includes(q) ||
            m.branch?.toLowerCase().includes(q);
          if (!hit) return false;
        }
        if (branchQ && branchQ !== 'ALL') {
          if (!String(m.branch || '').toLowerCase().includes(branchQ.toLowerCase())) return false;
        }
        if (statusQ && statusQ !== 'ALL') {
          if (String(m.status || '').toLowerCase() !== statusQ.toLowerCase()) return false;
        }
        return true;
      })
      .sort((a: any, b: any) =>
        String(b.date_of_receipt || '').localeCompare(String(a.date_of_receipt || ''))
      );

    return {
      data: localRows.slice(from, to + 1),
      count: localRows.length,
      page: safePage,
      pageSize: safePageSize,
      source: 'local',
    };
    }, 8000);
  },

  /**
   * Lightweight numeric-only summary + distinct bank branches for Centenary Bank header/KPIs.
   */
  async fetchCentenarySummary(filters?: {
    search?: string;
    month?: string;
    branch?: string;
    status?: string;
  }): Promise<{
    totalCount: number;
    totalLoan: number;
    totalDisbursements: number;
    totalLegalFees: number;
    totalVat: number;
    totalGrandTotal: number;
    branches: string[];
  }> {
    const empty = {
      totalCount: 0,
      totalLoan: 0,
      totalDisbursements: 0,
      totalLegalFees: 0,
      totalVat: 0,
      totalGrandTotal: 0,
      branches: [] as string[],
    };

    if (missingPbMortgageCollections.has('mortgage_cases')) return empty;

    const searchQ = escapePbFilterValue((filters?.search || '').trim().replace(/[,()]/g, ''));
    const monthQ = escapePbFilterValue((filters?.month || '').trim().replace(/[,()]/g, ''));
    const branchQ = escapePbFilterValue((filters?.branch || '').trim().replace(/[,()]/g, ''));
    const statusQ = escapePbFilterValue((filters?.status || '').trim());
    const summaryCacheKey = `mortgage:centenary:summary:${searchQ}:${monthQ}:${branchQ}:${statusQ}`;

    return cachedPbRequest(summaryCacheKey, async () => {
      try {
        const clauses: string[] = ['(bank_name~"Centenary" || client_bank_name~"Centenary")'];

        if (searchQ) {
          clauses.push(
            `(client_name~"${searchQ}" || mortgagor_name~"${searchQ}" || rim_no~"${searchQ}" || branch~"${searchQ}" || client_branch_location~"${searchQ}")`
          );
        }
        if (monthQ) {
          const shortMonth = escapePbFilterValue(monthQ.slice(0, 3));
          clauses.push(`(month_sheet~"${monthQ}" || month_sheet~"${shortMonth}" || source_sheet~"${monthQ}")`);
        }
        if (branchQ && branchQ !== 'ALL') {
          clauses.push(`(branch~"${branchQ}" || client_branch_location~"${branchQ}")`);
        }
        if (statusQ && statusQ !== 'ALL') {
          clauses.push(`status~"${statusQ}"`);
        }

        const res = await safePbGetFullList<any>('mortgage_cases', {
          filter: clauses.join(' && '),
          fields: 'id,loan_amount,total_disbursements,legal_fees,vat_18,grand_total,client_branch_location,branch',
          pageSize: 150,
        });
        if (res.missingCollection) missingPbMortgageCollections.add('mortgage_cases');
        if (res.error || !Array.isArray(res.data)) return empty;

        const branchSet = new Set<string>();
        const summary = res.data.reduce(
          (acc, row: any) => {
            acc.totalCount += 1;
            acc.totalLoan += Number(row.loan_amount || 0);
            acc.totalDisbursements += Number(row.total_disbursements || 0);
            acc.totalLegalFees += Number(row.legal_fees || 0);
            acc.totalVat += Number(row.vat_18 || 0);
            acc.totalGrandTotal += Number(row.grand_total || 0);
            const br = String(row.client_branch_location || row.branch || '').trim();
            if (br && br !== '-') branchSet.add(br);
            return acc;
          },
          { ...empty }
        );
        summary.branches = Array.from(branchSet).sort((a, b) => a.localeCompare(b));
        return summary;
      } catch {
        return empty;
      }
    }, 12000);
  },

  /**
   * Lazily fetches the complete record for a single mortgage ID.
   */
  async fetchMortgageById(id: string, fallbackBankName: string = 'Centenary Bank'): Promise<any | null> {
    if (!id) return null;

    if (isValidRecordId(id)) {
      for (const table of ['mortgage_cases', 'centenary_mortgage_cases'] as const) {
        if (missingPbMortgageCollections.has(table)) continue;
        try {
          const data = await pb.collection(table).getOne(id);
          if (data) {
            return normalizeMortgageRecord(data, fallbackBankName);
          }
        } catch (err: any) {
          if (isMissingCollectionError(err)) {
            missingPbMortgageCollections.add(table);
          }
        }
      }
    }

    const localMatch = readLocalMortgages().find((item: any) => String(item.id) === String(id));
    return localMatch ? normalizeMortgageRecord(localMatch, fallbackBankName) : null;
  },

  /**
   * Inserts a new mortgage file, syncing to Supabase `mortgage_cases`, `mortgages`,
   * local workstation `/api/mortgages`, and browser localStorage fallback.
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

    if (!isStrictSuper && isSuperAdminOnlyBank(targetBankName)) {
      const msg =
        'Restricted: This lending institution (I&M Bank, Bank of Baroda, KCB) is currently limited to Super Admin access.';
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

    const effectiveFirmName = isGlobalAdmin
      ? rawFirmBranchName || targetFirmMeta.name
      : effectiveUser.branchName || userFirmMeta.name;
    const effectiveFirmId = isGlobalAdmin ? targetFirmMeta.id : userFirmMeta.id;

    const effectivePayload = {
      ...payload,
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

    // 1. Insert into PocketBase `mortgage_cases` (centenary fallback only if mortgage_cases is absent)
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

    // 3. Persist to local workstation backend (/api/mortgages)
    try {
      const authHeaders = await buildMortgageAuthHeaders(effectiveUser);
      const res = await fetch('/api/mortgages', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(localBody),
      });

      if (res.ok) {
        const json = await res.json();
        if (json.data) {
          savedRecord = savedRecord || normalizeMortgageRecord(json.data, localBody.bank_name);
          localSaved = true;
        }
      }
    } catch (localErr: any) {
      console.warn('[MortgageService] Local save notice:', localErr);
    }

    // 4. Always mirror to browser localStorage so records NEVER fail to save locally
    const mirrored = upsertLocalMortgage(savedRecord || localBody);
    if (mirrored) {
      savedRecord = savedRecord || mirrored;
      localSaved = true;
    }

    if (cloudSaved || localSaved) {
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
      error: lastError || 'Failed to persist mortgage file. Please check server status.',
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
    if (
      !isStrictSuperAdmin(effectiveUser) &&
      (isSuperAdminOnlyBank(existingBankName) || isSuperAdminOnlyBank(requestedBankName))
    ) {
      const msg =
        'Restricted: This lending institution (I&M Bank, Bank of Baroda, KCB) is currently limited to Super Admin access.';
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

    let updatedRecord: any = null;
    let cloudSaved = false;
    let cloudError: string | undefined;
    const isRealUuid = isValidRecordId(String(id));

    // 1. Update Supabase `mortgage_cases` (schema-safe: strips unknown columns cleanly instead of silently failing)
    if (isRealUuid) {
      try {
        const mcPayload: Record<string, any> = {};
        if (updates.record_year !== undefined) mcPayload.record_year = parseInt(String(updates.record_year), 10);
        if (updates.month_sheet !== undefined) mcPayload.month_sheet = updates.month_sheet;
        if (updates.bank_name || updates.client_bank_name) {
          mcPayload.bank_name = updates.bank_name || updates.client_bank_name;
          mcPayload.client_bank_name = updates.client_bank_name || updates.bank_name;
        }
        // Bank Branch Station (never overwrites firm_branch_station / branch_id / branch_name)
        if (
          updates.bank_branch_station !== undefined ||
          updates.bankBranchStation !== undefined ||
          updates.bank_branch !== undefined ||
          updates.client_branch_location !== undefined ||
          updates.branch !== undefined
        ) {
          const bankBr =
            updates.bank_branch_station ??
            updates.bankBranchStation ??
            updates.bank_branch ??
            updates.client_branch_location ??
            updates.branch ??
            '';
          mcPayload.bank_branch_station = bankBr;
          mcPayload.branch = bankBr;
          mcPayload.client_branch_location = updates.client_branch_location ?? bankBr;
        }
        // Firm Branch Station (MK Advocates Office — never overwrites bank_branch_station)
        if (
          updates.firm_branch_station !== undefined ||
          updates.firmBranchStation !== undefined ||
          updates.branch_name !== undefined ||
          updates.branchName !== undefined ||
          updates.branch_id !== undefined ||
          updates.branchId !== undefined
        ) {
          const rawFirmName =
            updates.firm_branch_station ?? updates.firmBranchStation ?? updates.branch_name ?? updates.branchName;
          const rawFirmId = updates.branch_id ?? updates.branchId;
          const firmMeta = resolveBranchMeta(rawFirmId || undefined, rawFirmName || undefined);
          mcPayload.firm_branch_station = rawFirmName || firmMeta.name;
          mcPayload.branch_name = rawFirmName || firmMeta.name;
          mcPayload.branch_id = firmMeta.id;
        }
        if (updates.client_name || updates.mortgagor_name || updates.borrower_name) {
          const cname = updates.client_name || updates.mortgagor_name || updates.borrower_name;
          mcPayload.client_name = cname;
          mcPayload.mortgagor_name = cname;
        }
        if (updates.rim_no !== undefined) mcPayload.rim_no = updates.rim_no;
        if (updates.property_description !== undefined) mcPayload.property_description = updates.property_description;
        if (updates.loan_amount !== undefined) mcPayload.loan_amount = Number(updates.loan_amount);
        if (updates.search_fee !== undefined) mcPayload.search_fee = Number(updates.search_fee);
        if (updates.stamp_duty !== undefined) mcPayload.stamp_duty = Number(updates.stamp_duty);
        if (updates.extra_copies !== undefined) mcPayload.extra_copies = Number(updates.extra_copies);
        if (updates.registration_fee !== undefined || updates.registration !== undefined) {
          mcPayload.registration_fee = Number(updates.registration_fee ?? updates.registration ?? 0);
        }
        if (updates.bank_charges !== undefined) mcPayload.bank_charges = Number(updates.bank_charges);
        if (updates.transport !== undefined) mcPayload.transport = Number(updates.transport);
        if (updates.linkage_fees !== undefined) mcPayload.linkage_fees = Number(updates.linkage_fees);
        if (updates.filing_fee !== undefined) mcPayload.filing_fee = Number(updates.filing_fee);
        if (updates.valuation_fee !== undefined) mcPayload.valuation_fee = Number(updates.valuation_fee);
        if (updates.courier_fee !== undefined) mcPayload.courier_fee = Number(updates.courier_fee);
        if (updates.other_disbursements !== undefined || updates.other_fees !== undefined || updates.other !== undefined) {
          const otherVal = Number(updates.other_disbursements ?? updates.other_fees ?? updates.other ?? 0);
          mcPayload.other_disbursements = otherVal;
          mcPayload.other_fees = otherVal;
        }
        if (updates.total_disbursements !== undefined) mcPayload.total_disbursements = Number(updates.total_disbursements);
        if (updates.legal_fees !== undefined) mcPayload.legal_fees = Number(updates.legal_fees);
        if (updates.vat_18 !== undefined || updates.vat !== undefined) {
          mcPayload.vat_18 = Number(updates.vat_18 ?? updates.vat ?? 0);
        }
        if (updates.grand_total !== undefined) mcPayload.grand_total = Number(updates.grand_total);
        if (updates.date_of_receipt !== undefined) mcPayload.date_of_receipt = updates.date_of_receipt || null;
        if (updates.date_of_payment !== undefined) mcPayload.date_of_payment = updates.date_of_payment || null;
        if (updates.date_of_return !== undefined) mcPayload.date_of_return = updates.date_of_return || null;
        if (updates.date_instructed !== undefined) mcPayload.date_instructed = updates.date_instructed || null;
        if (updates.date_sent_registration !== undefined) mcPayload.date_sent_registration = updates.date_sent_registration || null;
        if (updates.date_registered !== undefined) mcPayload.date_registered = updates.date_registered || null;
        if (updates.department !== undefined) mcPayload.department = updates.department;
        if (updates.assigned_lawyer_id !== undefined) mcPayload.assigned_lawyer_id = updates.assigned_lawyer_id || null;
        if (updates.assigned_lawyer_name !== undefined) mcPayload.assigned_lawyer_name = updates.assigned_lawyer_name;
        if (updates.transfer_reason !== undefined) mcPayload.transfer_reason = updates.transfer_reason;
        if (updates.comments !== undefined) mcPayload.comments = updates.comments;
        if (updates.status !== undefined) mcPayload.status = updates.status;

        // Bank-specific optional columns & JSONB extension
        const specificFields = buildBankSpecificData({ ...(existingRecord || {}), ...updates });
        if (Object.keys(specificFields).length > 0) {
          mcPayload.bank_specific_data = specificFields;
        }
        [
          'customer_cif',
          'facility_reference',
          'relationship_manager',
          'security_type',
          'title_type',
          'baroda_account_no',
          'scheme_code',
          'sanction_letter_ref',
          'security_nature',
          'ura_prn',
          'title_custody_status',
          'baroda_branch_code',
          'kcb_customer_id',
          'panel_instruction_no',
          'facility_type',
          'perfection_stage',
          'instrument_number',
        ].forEach((k) => {
          if (updates[k] !== undefined) mcPayload[k] = updates[k];
        });
        ['sanction_date', 'sla_target_date'].forEach((k) => {
          if (updates[k] !== undefined) mcPayload[k] = updates[k] || null;
        });
        if (updates.forced_sale_value !== undefined) mcPayload.forced_sale_value = Number(updates.forced_sale_value) || 0;
        if (updates.turnaround_days !== undefined && updates.turnaround_days !== '') {
          mcPayload.turnaround_days = Number(updates.turnaround_days);
        }

        const { data: mcData, error: mcErr } = await safeMortgageTableMutation(
          'mortgage_cases',
          'update',
          mcPayload,
          id
        );

        if (!mcErr && mcData && mcData.length > 0) {
          updatedRecord = mcData[0];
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
    if (
      !isStrictSuperAdmin(effectiveUser) &&
      isSuperAdminOnlyBank(targetRecord?.bank_name || targetRecord?.client_bank_name)
    ) {
      showCleanMessage(
        'Restricted: This lending institution (I&M Bank, Bank of Baroda, KCB) is currently limited to Super Admin access.',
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
