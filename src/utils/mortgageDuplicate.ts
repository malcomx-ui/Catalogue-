/**
 * Shared duplicate detection utilities for Finance Trust Bank (FTB)
 * and Opportunity Bank (OPB) mortgage records across forms, services,
 * and bulk Excel/CSV imports.
 */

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
  shortLabel: string;
  reason: string;
}

const IGNORED_PRN_TOKENS = new Set(['', '-', '--', 'n/a', 'na', 'none', 'nil', 'null', 'undefined']);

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
  if (rawPrn === null || rawPrn === undefined) return [];
  const str = String(rawPrn).trim();
  if (!str) return [];
  const parts = str
    .split(/[/,;\n]+/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => !IGNORED_PRN_TOKENS.has(p.toLowerCase()));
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
  prnTokens: string[];
  borrowerKey: string;
  dateKey: string;
  loanAmount: number;
  propertyKey: string;
}

const buildIndexedEntry = (
  record: Record<string, any>,
  source: MortgageDuplicateSource,
  rowNumber?: number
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
  const sourceLabel =
    entry.source === 'register'
      ? 'existing register'
      : entry.rowNumber
        ? `earlier uploaded row (Row ${entry.rowNumber})`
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
          : `Duplicate PRN in file${entry.rowNumber ? ` (Row ${entry.rowNumber})` : ''}`,
      reason: `PRN "${prnDisplay || matchedPrn}" already exists in ${sourceLabel} (${borrowerDisplay}${entry.dateKey ? `, ${entry.dateKey}` : ''}).`,
    };
  }

  if (matchType === 'borrower_date_loan') {
    return {
      shortLabel:
        entry.source === 'register'
          ? `Duplicate record in register`
          : `Duplicate in file${entry.rowNumber ? ` (Row ${entry.rowNumber})` : ''}`,
      reason: `Borrower "${borrowerDisplay}" with instruction date ${dateDisplay} and loan amount ${loanDisplay} already exists in ${sourceLabel}.`,
    };
  }

  return {
    shortLabel:
      entry.source === 'register'
        ? `Duplicate record in register`
        : `Duplicate in file${entry.rowNumber ? ` (Row ${entry.rowNumber})` : ''}`,
    reason: `Borrower "${borrowerDisplay}" with instruction date ${dateDisplay} and matching property description already exists in ${sourceLabel}.`,
  };
};

export interface MortgageDuplicateIndex {
  add: (
    record: Record<string, any>,
    options?: { source?: MortgageDuplicateSource; rowNumber?: number }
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
    options?: { source?: MortgageDuplicateSource; rowNumber?: number }
  ) => {
    if (!record || typeof record !== 'object') return;
    const entry = buildIndexedEntry(record, options?.source || 'register', options?.rowNumber);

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
