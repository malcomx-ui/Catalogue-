/**
 * Shared duplicate detection and non-destructive missing-field merge utilities
 * for Finance Trust Bank (FTB) and Opportunity Bank (OPB) mortgage records
 * across forms, services, and bulk Excel/CSV imports.
 */
import {
  derivePeriodFromInstructionDate,
  extractRecordPrnStatus,
} from './mortgagePeriod';

export type MortgageDuplicateMatchType =
  | 'prn'
  | 'borrower_date_loan'
  | 'borrower_date_property';

export type MortgageDuplicateSource = 'register' | 'upload';

export interface MortgageDuplicateMatch {
  matchType: MortgageDuplicateMatchType;
  source: MortgageDuplicateSource;
  matchedRecord: Record<string, any>;
  matchedPrn?: string;
  matchedRowNumber?: number;
  matchedSheetName?: string;
  shortLabel: string;
  reason: string;
}

const IGNORED_PRN_TOKENS = new Set([
  '',
  '-',
  '--',
  '---',
  '–',
  '—',
  'n/a',
  'na',
  'n.a',
  'n.a.',
  'not applicable',
  'none',
  'nil',
  'null',
  'undefined',
  'paid',
  'unpaid',
  'not paid',
  'partially paid',
  'part paid',
  'partially_paid',
  'pending payment',
  'fully paid',
]);

export const isPaymentStatusValue = (raw: any): boolean => {
  if (raw === null || raw === undefined) return false;
  const cleaned = String(raw)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return (
    cleaned === 'paid' ||
    cleaned === 'unpaid' ||
    cleaned === 'not paid' ||
    cleaned === 'partially paid' ||
    cleaned === 'part paid' ||
    cleaned === 'partially_paid' ||
    cleaned === 'pending payment' ||
    cleaned === 'fully paid'
  );
};

export const isPlaceholderPrn = (raw: any): boolean => {
  if (raw === null || raw === undefined) return true;
  const cleaned = String(raw)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!cleaned) return true;
  if (isPaymentStatusValue(cleaned)) return true;
  const compactSlash = cleaned.replace(/\s*\/\s*/g, '/');
  if (IGNORED_PRN_TOKENS.has(cleaned) || IGNORED_PRN_TOKENS.has(compactSlash)) {
    return true;
  }
  if (/^[-–—_./\\,\s]+$/.test(cleaned)) {
    return true;
  }
  return false;
};

const normalizeTextKey = (val: any): string =>
  String(val ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

export const normalizeInstructionDateKey = (record: Record<string, any>): string => {
  const raw = String(
    record?.date_of_instruction ??
      record?.date_of_instructions ??
      record?.instruction_date ??
      record?.date_of_receipt ??
      record?.metadata?.date_of_instruction ??
      record?.metadata?.date_of_receipt ??
      ''
  ).trim();
  if (!raw) return '';
  const isoMatch = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return raw.toLowerCase();
};

export const normalizeLoanAmountKey = (record: Record<string, any>): number => {
  const raw = record?.loan_amount ?? record?.facility_amount ?? record?.metadata?.loan_amount;
  if (raw === null || raw === undefined || raw === '') return 0;
  const num =
    typeof raw === 'number'
      ? raw
      : parseFloat(String(raw).replace(/ugx/gi, '').replace(/,/g, '').trim());
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 100) / 100;
};

export const extractNormalizedPrnTokens = (rawPrn: any): string[] => {
  if (isPlaceholderPrn(rawPrn)) return [];
  const str = String(rawPrn)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!str) return [];
  // Strip standalone "n/a" / "n / a" placeholders before splitting on "/" so "N/A" is never split into "N" and "A"
  const sanitized = str.replace(/(^|[/,;\n\s])n\s*\/\s*a(?=$|[/,;\n\s])/gi, '$1');
  const parts = sanitized
    .split(/[/,;\n]+/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => !isPlaceholderPrn(p));
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tokens.push(key);
    }
  }
  return tokens;
};

interface IndexedDuplicateEntry {
  record: Record<string, any>;
  id: string;
  source: MortgageDuplicateSource;
  rowNumber?: number;
  sheetName?: string;
  prnTokens: string[];
  borrowerKey: string;
  dateKey: string;
  loanAmount: number;
  propertyKey: string;
}

const buildIndexedEntry = (
  record: Record<string, any>,
  source: MortgageDuplicateSource,
  rowNumber?: number,
  sheetName?: string
): IndexedDuplicateEntry => {
  const rawPrn =
    record?.prn ??
    record?.PRN ??
    record?.mortgage_no ??
    record?.rim_no ??
    record?.metadata?.prn ??
    '';
  const borrowerRaw =
    record?.borrower_name ??
    record?.client_name ??
    record?.metadata?.borrower_name ??
    record?.metadata?.client_name ??
    '';
  const propertyRaw =
    record?.property_description ?? record?.metadata?.property_description ?? '';

  return {
    record,
    id: String(record?.id ?? '').trim(),
    source,
    rowNumber,
    sheetName,
    prnTokens: extractNormalizedPrnTokens(rawPrn),
    borrowerKey: normalizeTextKey(borrowerRaw),
    dateKey: normalizeInstructionDateKey(record),
    loanAmount: normalizeLoanAmountKey(record),
    propertyKey: normalizeTextKey(propertyRaw),
  };
};

const formatReasonForMatch = (
  matchType: MortgageDuplicateMatchType,
  entry: IndexedDuplicateEntry,
  matchedPrn?: string
): { shortLabel: string; reason: string } => {
  const rowRef = entry.rowNumber
    ? entry.sheetName
      ? `${entry.sheetName} · Row ${entry.rowNumber}`
      : `Row ${entry.rowNumber}`
    : '';
  const sourceLabel =
    entry.source === 'register'
      ? 'existing register'
      : rowRef
        ? `earlier uploaded row (${rowRef})`
        : 'earlier uploaded row';

  const borrowerDisplay = String(
    entry.record?.borrower_name ?? entry.record?.client_name ?? 'Unknown borrower'
  ).trim();
  const dateDisplay = entry.dateKey || 'same date';
  const loanDisplay =
    entry.loanAmount > 0 ? `UGX ${entry.loanAmount.toLocaleString()}` : '';

  if (matchType === 'prn') {
    const prnDisplay = String(entry.record?.prn || matchedPrn || '').trim();
    return {
      shortLabel:
        entry.source === 'register'
          ? `Duplicate PRN in register`
          : `Duplicate PRN in file${rowRef ? ` (${rowRef})` : ''}`,
      reason: `PRN "${prnDisplay || matchedPrn}" already exists in ${sourceLabel} (${borrowerDisplay}${entry.dateKey ? `, ${entry.dateKey}` : ''}).`,
    };
  }

  if (matchType === 'borrower_date_loan') {
    return {
      shortLabel:
        entry.source === 'register'
          ? `Duplicate record in register`
          : `Duplicate in file${rowRef ? ` (${rowRef})` : ''}`,
      reason: `Borrower "${borrowerDisplay}" with instruction date ${dateDisplay} and loan amount ${loanDisplay} already exists in ${sourceLabel}.`,
    };
  }

  return {
    shortLabel:
      entry.source === 'register'
        ? `Duplicate record in register`
        : `Duplicate in file${rowRef ? ` (${rowRef})` : ''}`,
    reason: `Borrower "${borrowerDisplay}" with instruction date ${dateDisplay} and matching property description already exists in ${sourceLabel}.`,
  };
};

export interface MortgageDuplicateIndex {
  add: (
    record: Record<string, any>,
    options?: { source?: MortgageDuplicateSource; rowNumber?: number; sheetName?: string }
  ) => void;
  findDuplicate: (
    candidate: Record<string, any>,
    excludeId?: string | null
  ) => MortgageDuplicateMatch | null;
}

export function createMortgageDuplicateIndex(
  existingRecords: Array<Record<string, any>> = []
): MortgageDuplicateIndex {
  const byPrn = new Map<string, IndexedDuplicateEntry[]>();
  const byBorrowerDateLoan = new Map<string, IndexedDuplicateEntry[]>();
  const byBorrowerDateProperty = new Map<string, IndexedDuplicateEntry[]>();

  const pushToMap = (
    map: Map<string, IndexedDuplicateEntry[]>,
    key: string,
    entry: IndexedDuplicateEntry
  ) => {
    const list = map.get(key);
    if (list) {
      list.push(entry);
    } else {
      map.set(key, [entry]);
    }
  };

  const add = (
    record: Record<string, any>,
    options?: { source?: MortgageDuplicateSource; rowNumber?: number; sheetName?: string }
  ) => {
    if (!record || typeof record !== 'object') return;
    const entry = buildIndexedEntry(
      record,
      options?.source || 'register',
      options?.rowNumber,
      options?.sheetName
    );

    for (const token of entry.prnTokens) {
      pushToMap(byPrn, token, entry);
    }

    if (entry.borrowerKey && entry.dateKey) {
      if (entry.loanAmount > 0) {
        pushToMap(
          byBorrowerDateLoan,
          `${entry.borrowerKey}||${entry.dateKey}||${entry.loanAmount}`,
          entry
        );
      }
      if (entry.propertyKey) {
        pushToMap(
          byBorrowerDateProperty,
          `${entry.borrowerKey}||${entry.dateKey}||${entry.propertyKey}`,
          entry
        );
      }
    }
  };

  for (const rec of existingRecords) {
    add(rec, { source: 'register' });
  }

  const findDuplicate = (
    candidate: Record<string, any>,
    excludeId?: string | null
  ): MortgageDuplicateMatch | null => {
    if (!candidate || typeof candidate !== 'object') return null;
    const exclude = String(excludeId ?? '').trim();
    const probe = buildIndexedEntry(candidate, 'upload');

    const isDifferentRecord = (entry: IndexedDuplicateEntry): boolean => {
      if (!exclude) return true;
      return !entry.id || entry.id !== exclude;
    };

    // 1. Primary check: exact normalized PRN token match (when non-empty)
    for (const token of probe.prnTokens) {
      const bucket = byPrn.get(token);
      if (!bucket) continue;
      const hit = bucket.find(isDifferentRecord);
      if (hit) {
        const { shortLabel, reason } = formatReasonForMatch('prn', hit, token);
        return {
          matchType: 'prn',
          source: hit.source,
          matchedRecord: hit.record,
          matchedPrn: token,
          matchedRowNumber: hit.rowNumber,
          matchedSheetName: hit.sheetName,
          shortLabel,
          reason,
        };
      }
    }

    // 2. Secondary composite checks: borrower_name + date_of_instruction + loan_amount OR property_description.
    // If both records carry non-empty PRNs and none matched above, they are distinct PRN filings (e.g. slash-split PRNs).
    const hasDistinctNonEmptyPrns = (entry: IndexedDuplicateEntry): boolean =>
      probe.prnTokens.length > 0 && entry.prnTokens.length > 0;

    if (probe.borrowerKey && probe.dateKey) {
      if (probe.loanAmount > 0) {
        const loanKey = `${probe.borrowerKey}||${probe.dateKey}||${probe.loanAmount}`;
        const bucket = byBorrowerDateLoan.get(loanKey);
        if (bucket) {
          const hit = bucket.find(
            (entry) => isDifferentRecord(entry) && !hasDistinctNonEmptyPrns(entry)
          );
          if (hit) {
            const { shortLabel, reason } = formatReasonForMatch('borrower_date_loan', hit);
            return {
              matchType: 'borrower_date_loan',
              source: hit.source,
              matchedRecord: hit.record,
              matchedRowNumber: hit.rowNumber,
              matchedSheetName: hit.sheetName,
              shortLabel,
              reason,
            };
          }
        }
      }

      if (probe.propertyKey) {
        const propKey = `${probe.borrowerKey}||${probe.dateKey}||${probe.propertyKey}`;
        const bucket = byBorrowerDateProperty.get(propKey);
        if (bucket) {
          const hit = bucket.find(
            (entry) => isDifferentRecord(entry) && !hasDistinctNonEmptyPrns(entry)
          );
          if (hit) {
            const { shortLabel, reason } = formatReasonForMatch('borrower_date_property', hit);
            return {
              matchType: 'borrower_date_property',
              source: hit.source,
              matchedRecord: hit.record,
              matchedRowNumber: hit.rowNumber,
              matchedSheetName: hit.sheetName,
              shortLabel,
              reason,
            };
          }
        }
      }
    }

    return null;
  };

  return { add, findDuplicate };
}

export function findMortgageDuplicate(
  candidate: Record<string, any>,
  existingRecords: Array<Record<string, any>>,
  excludeId?: string | null
): MortgageDuplicateMatch | null {
  const index = createMortgageDuplicateIndex(existingRecords);
  return index.findDuplicate(candidate, excludeId);
}

export function formatMortgageDuplicateMessage(
  match: MortgageDuplicateMatch,
  bankLabel: string
): string {
  const borrower = String(
    match.matchedRecord?.borrower_name ?? match.matchedRecord?.client_name ?? 'Unknown borrower'
  ).trim();
  const dateKey = normalizeInstructionDateKey(match.matchedRecord);
  const loanAmt = normalizeLoanAmountKey(match.matchedRecord);
  const prnVal = String(match.matchedRecord?.prn ?? match.matchedPrn ?? '').trim();

  if (match.matchType === 'prn') {
    return `Duplicate Entry Blocked: PRN "${prnVal}" already exists in ${bankLabel} (Borrower: ${borrower}${dateKey ? `, Instruction Date: ${dateKey}` : ''}).`;
  }
  if (match.matchType === 'borrower_date_loan') {
    return `Duplicate Entry Blocked: A ${bankLabel} record for "${borrower}" on ${dateKey} with Loan Amount UGX ${loanAmt.toLocaleString()} already exists.`;
  }
  return `Duplicate Entry Blocked: A ${bankLabel} record for "${borrower}" on ${dateKey} with the same property description already exists.`;
}

export interface MortgageMissingFieldMergeResult {
  mergedRecord: Record<string, any>;
  filledFields: string[];
  filledFieldLabels: string[];
  hasUpdates: boolean;
}

const isBlankStr = (val: any): boolean => String(val ?? '').trim() === '';

const parseMergeNumber = (val: any): number => {
  if (val === null || val === undefined || val === '') return 0;
  const num =
    typeof val === 'number'
      ? val
      : parseFloat(String(val).replace(/ugx/gi, '').replace(/,/g, '').trim());
  return Number.isFinite(num) ? num : 0;
};

/**
 * Non-destructively merges an incoming spreadsheet row into an existing mortgage record.
 * - NEVER deletes or clears any existing data.
 * - ONLY fills fields that are currently empty / missing / unset (or <= 0 for monetary amounts) on `existing`.
 * - NEVER overwrites already-populated fields with blank cells or different values.
 */
export function mergeMissingMortgageFields(
  existing: Record<string, any>,
  incoming: Record<string, any>,
  options: { bank: 'ftb' | 'opb' }
): MortgageMissingFieldMergeResult {
  const merged: Record<string, any> = {
    ...existing,
    metadata:
      existing?.metadata && typeof existing.metadata === 'object'
        ? { ...existing.metadata }
        : undefined,
  };
  const filledFields: string[] = [];
  const filledFieldLabels: string[] = [];

  const markFilled = (field: string, label: string) => {
    if (!filledFields.includes(field)) {
      filledFields.push(field);
      filledFieldLabels.push(label);
    }
  };

  const fillText = (field: string, label: string, existingVal: any, incomingVal: any) => {
    if (isBlankStr(existingVal) && !isBlankStr(incomingVal)) {
      merged[field] = String(incomingVal).trim();
      markFilled(field, label);
    }
  };

  const fillNumber = (field: string, label: string) => {
    const existingNum = parseMergeNumber(existing?.[field]);
    const incomingNum = parseMergeNumber(incoming?.[field]);
    if (existingNum <= 0 && incomingNum > 0) {
      merged[field] = incomingNum;
      markFilled(field, label);
    }
  };

  // 1. PRN (only if existing PRN is blank/empty)
  if (
    extractNormalizedPrnTokens(existing?.prn).length === 0 &&
    extractNormalizedPrnTokens(incoming?.prn).length > 0
  ) {
    merged.prn = String(incoming.prn).trim();
    markFilled('prn', 'PRN');
  }

  // 2. PRN Status (only if existing prn_status / PRN_Status / payment_status_prn is blank)
  const existingPrnStatus = extractRecordPrnStatus(existing);
  const incomingPrnStatus = extractRecordPrnStatus(incoming);
  if (!existingPrnStatus && incomingPrnStatus) {
    merged.prn_status = incomingPrnStatus;
    merged.PRN_Status = incomingPrnStatus;
    merged.payment_status_prn = incomingPrnStatus;
    markFilled('prn_status', 'PRN Status');
  }

  // 3. Instruction / Receipt Date & derived Month/Year (only if missing on existing)
  const existingInstr = String(
    existing?.date_of_instruction ?? existing?.date_of_receipt ?? ''
  ).trim();
  const incomingInstr = String(
    incoming?.date_of_instruction ?? incoming?.date_of_receipt ?? ''
  ).trim();
  if (!existingInstr && incomingInstr) {
    merged.date_of_instruction = incomingInstr;
    if (isBlankStr(existing?.date_of_receipt)) {
      merged.date_of_receipt = incomingInstr;
    }
    const derived = derivePeriodFromInstructionDate(
      incomingInstr,
      incomingInstr,
      existing?.month_sheet,
      existing?.record_year
    );
    if (isBlankStr(existing?.month_sheet) && derived.month_sheet) {
      merged.month_sheet = derived.month_sheet;
    }
    if (parseMergeNumber(existing?.record_year) <= 0 && derived.record_year) {
      merged.record_year = derived.record_year;
    }
    markFilled('date_of_instruction', 'Date of Instruction');
  } else if (isBlankStr(existing?.date_of_receipt) && !isBlankStr(incoming?.date_of_receipt)) {
    merged.date_of_receipt = String(incoming.date_of_receipt).trim();
    markFilled('date_of_receipt', 'Date of Receipt');
  }

  // 4. Branches & Property Description
  fillText(
    'bank_branch_station',
    'Bank Branch',
    existing?.bank_branch_station,
    incoming?.bank_branch_station
  );

  if (isBlankStr(existing?.firm_branch_station) && isBlankStr(existing?.branch_name)) {
    const incomingFirmBranch = String(
      incoming?.firm_branch_station ?? incoming?.branch_name ?? ''
    ).trim();
    if (incomingFirmBranch) {
      merged.firm_branch_station = incomingFirmBranch;
      merged.branch_name = incomingFirmBranch;
      if (isBlankStr(existing?.branch_id) && !isBlankStr(incoming?.branch_id)) {
        merged.branch_id = String(incoming.branch_id).trim();
      }
      markFilled('firm_branch_station', 'MK Firm Branch');
    }
  }

  fillText(
    'property_description',
    'Property Description',
    existing?.property_description,
    incoming?.property_description
  );

  // 5. OPB-specific Type of Mortgage
  if (options.bank === 'opb') {
    fillText(
      'type_of_mortgage',
      'Type of Mortgage',
      existing?.type_of_mortgage,
      incoming?.type_of_mortgage
    );
  }

  // 6. Monetary fields (only fill when existing is missing / 0 and incoming > 0)
  fillNumber('loan_amount', 'Loan Amount');
  fillNumber('stamp_duty', 'Stamp Duty');
  fillNumber('extra_copies', 'Extra Copies');
  fillNumber('registration_fee', 'Registration Fee');
  fillNumber('other_fees', 'Other Fees');
  fillNumber('bank_charges', 'Bank Charges');
  fillNumber('transport', 'Transport');

  if (parseMergeNumber(existing?.total_disbursements) <= 0) {
    const incomingDisb = parseMergeNumber(incoming?.total_disbursements);
    const computedMergedDisb =
      parseMergeNumber(merged.stamp_duty) +
      parseMergeNumber(merged.extra_copies) +
      parseMergeNumber(merged.registration_fee) +
      parseMergeNumber(merged.other_fees) +
      parseMergeNumber(merged.bank_charges) +
      parseMergeNumber(merged.transport);
    const nextDisb = incomingDisb > 0 ? incomingDisb : computedMergedDisb;
    if (nextDisb > 0) {
      merged.total_disbursements = nextDisb;
      markFilled('total_disbursements', 'Total Disbursements');
    }
  }

  fillNumber('legal_fees', 'Legal Fees');

  if (parseMergeNumber(existing?.vat_18) <= 0) {
    const incomingVat = parseMergeNumber(incoming?.vat_18);
    const derivedVat =
      incomingVat > 0
        ? incomingVat
        : parseMergeNumber(existing?.legal_fees) <= 0 && parseMergeNumber(merged.legal_fees) > 0
          ? Math.round(parseMergeNumber(merged.legal_fees) * 0.18)
          : 0;
    if (derivedVat > 0) {
      merged.vat_18 = derivedVat;
      markFilled('vat_18', 'VAT 18%');
    }
  }

  if (parseMergeNumber(existing?.grand_total) <= 0) {
    const incomingGrand = parseMergeNumber(incoming?.grand_total);
    const computedGrand =
      parseMergeNumber(merged.total_disbursements) +
      parseMergeNumber(merged.legal_fees) +
      parseMergeNumber(merged.vat_18);
    const nextGrand = incomingGrand > 0 ? incomingGrand : computedGrand;
    if (nextGrand > 0) {
      merged.grand_total = nextGrand;
      markFilled('grand_total', 'Grand Total');
    }
  }

  // Amount Paid is independent of fee / Grand Total calculations
  fillNumber('amount_paid', 'Amount Paid');

  // 7. Payment & Return Dates
  fillText('date_of_payment', 'Date of Payment', existing?.date_of_payment, incoming?.date_of_payment);
  fillText('date_of_return', 'Date of Return', existing?.date_of_return, incoming?.date_of_return);

  // 8. Comments / Remarks (only fill if existing comments/remarks are blank)
  const existingComments = String(
    existing?.comments ||
      existing?.remarks ||
      existing?.comments_remarks ||
      existing?.notes ||
      existing?.metadata?.comments ||
      ''
  ).trim();
  const incomingComments = String(
    incoming?.comments ||
      incoming?.remarks ||
      incoming?.comments_remarks ||
      incoming?.notes ||
      ''
  ).trim();
  if (!existingComments && incomingComments) {
    merged.comments = incomingComments;
    markFilled('comments', 'Comments / Remarks');
  }

  // 9. Status fields
  if (options.bank === 'ftb') {
    if (isBlankStr(existing?.status) && !isBlankStr(incoming?.status)) {
      merged.status = String(incoming.status).trim();
      markFilled('status', 'Status');
    }
  } else {
    const existingPayStatus = String(existing?.status_of_payment ?? '').trim();
    const incomingPayStatus = String(incoming?.status_of_payment ?? '').trim();
    if (!existingPayStatus && incomingPayStatus) {
      merged.status_of_payment = incomingPayStatus;
      markFilled('status_of_payment', 'Status of Payment');
    } else if (
      existingPayStatus.toLowerCase() === 'unpaid' &&
      parseMergeNumber(existing?.amount_paid) <= 0 &&
      isBlankStr(existing?.date_of_payment)
    ) {
      const hasNewPaymentEvidence =
        incomingPayStatus === 'Paid' ||
        incomingPayStatus === 'Partially Paid' ||
        parseMergeNumber(merged.amount_paid) > 0 ||
        !isBlankStr(merged.date_of_payment);
      if (hasNewPaymentEvidence) {
        const nextPayStatus =
          incomingPayStatus === 'Paid' || incomingPayStatus === 'Partially Paid'
            ? incomingPayStatus
            : parseMergeNumber(merged.grand_total) > 0 &&
                parseMergeNumber(merged.amount_paid) > 0 &&
                parseMergeNumber(merged.amount_paid) < parseMergeNumber(merged.grand_total)
              ? 'Partially Paid'
              : 'Paid';
        merged.status_of_payment = nextPayStatus;
        markFilled('status_of_payment', 'Status of Payment');
      }
    }
  }

  return {
    mergedRecord: merged,
    filledFields,
    filledFieldLabels,
    hasUpdates: filledFields.length > 0,
  };
}
