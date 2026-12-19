import { CANONICAL_BRANCH_REGISTRY } from '../lib/branchRegistry';

export const CANONICAL_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const pad2 = (n: number): string => String(n).padStart(2, '0');

export function normalizeCanonicalMonthName(raw?: string | number | null): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const idx = Math.trunc(raw);
    return idx >= 1 && idx <= 12 ? CANONICAL_MONTHS[idx - 1] : '';
  }
  const clean = String(raw).trim().toLowerCase();
  if (!clean) return '';

  if (/^\d{1,2}$/.test(clean)) {
    const idx = Number(clean);
    return idx >= 1 && idx <= 12 ? CANONICAL_MONTHS[idx - 1] : '';
  }

  const exact = CANONICAL_MONTHS.find((m) => m.toLowerCase() === clean);
  if (exact) return exact;

  const prefix3 = clean.slice(0, 3);
  const byPrefix = CANONICAL_MONTHS.find((m) => m.toLowerCase().startsWith(prefix3));
  return byPrefix || '';
}

export function parseInstructionIsoDate(raw?: any): string {
  if (raw === null || raw === undefined || raw === '') return '';

  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return `${raw.getFullYear()}-${pad2(raw.getMonth() + 1)}-${pad2(raw.getDate())}`;
  }

  const str = String(raw).replace(/\u00a0/g, ' ').trim();
  if (!str) return '';

  // ISO or YYYY-MM-DD / YYYY/MM/DD (avoid UTC timezone shift by parsing string parts directly)
  const ymdMatch = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (ymdMatch) {
    const y = Number(ymdMatch[1]);
    const m = Number(ymdMatch[2]);
    const d = Number(ymdMatch[3]);
    if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${pad2(m)}-${pad2(d)}`;
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY (East African / UK date convention first)
  const dmyMatch = str.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:\s.*)?$/);
  if (dmyMatch) {
    const first = Number(dmyMatch[1]);
    const second = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    if (year >= 1900 && year <= 2100) {
      if (second >= 1 && second <= 12 && first >= 1 && first <= 31) {
        return `${year}-${pad2(second)}-${pad2(first)}`;
      }
      if (first >= 1 && first <= 12 && second >= 1 && second <= 31) {
        return `${year}-${pad2(first)}-${pad2(second)}`;
      }
    }
  }

  // Month-name date formats e.g. "14 Nov 2025", "Nov 14, 2025", "14-November-2025"
  const namedMonthMatch = str.match(
    /^(\d{1,2})[\s/-]+([A-Za-z]{3,12})[\s,/-]+(\d{2,4})$|^([A-Za-z]{3,12})[\s/-]+(\d{1,2})[\s,/-]+(\d{2,4})$/
  );
  if (namedMonthMatch) {
    const day = Number(namedMonthMatch[1] || namedMonthMatch[5]);
    const monthStr = namedMonthMatch[2] || namedMonthMatch[4];
    let year = Number(namedMonthMatch[3] || namedMonthMatch[6]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    const normMonth = normalizeCanonicalMonthName(monthStr);
    const monthIdx = CANONICAL_MONTHS.indexOf(normMonth as any) + 1;
    if (year >= 1900 && year <= 2100 && monthIdx >= 1 && day >= 1 && day <= 31) {
      return `${year}-${pad2(monthIdx)}-${pad2(day)}`;
    }
  }

  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    if (y >= 1900 && y <= 2100) {
      return `${y}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`;
    }
  }

  return '';
}

export interface DerivedInstructionPeriod {
  month_sheet: string;
  record_year: number | undefined;
  isoDate: string;
}

/**
 * Derives `month_sheet` and `record_year` directly from `date_of_instruction`
 * (or `fallbackDate` such as `date_of_receipt` only when `date_of_instruction` is empty).
 * Falls back to explicit `existingMonth` / `existingYear` ONLY when no valid instruction date exists.
 */
export function derivePeriodFromInstructionDate(
  dateOfInstruction?: any,
  fallbackDate?: any,
  existingMonth?: any,
  existingYear?: any
): DerivedInstructionPeriod {
  const isoDate =
    parseInstructionIsoDate(dateOfInstruction) || parseInstructionIsoDate(fallbackDate);

  if (isoDate) {
    const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
      const year = Number(match[1]);
      const monthIdx = Number(match[2]);
      const monthName =
        monthIdx >= 1 && monthIdx <= 12 ? CANONICAL_MONTHS[monthIdx - 1] : '';
      return {
        month_sheet: monthName,
        record_year: Number.isFinite(year) ? year : undefined,
        isoDate,
      };
    }
  }

  const fallbackMonth = normalizeCanonicalMonthName(existingMonth);
  const parsedExistingYear = Number(existingYear);
  return {
    month_sheet: fallbackMonth,
    record_year:
      Number.isFinite(parsedExistingYear) && parsedExistingYear >= 1900
        ? parsedExistingYear
        : undefined,
    isoDate: '',
  };
}

export interface MortgagePeriodFilterOptions {
  month?: string;
  year?: string | number;
  dateFrom?: string;
  dateTo?: string;
}

export function getRecordInstructionIsoDate(rec: Record<string, any>): string {
  return (
    parseInstructionIsoDate(rec?.date_of_instruction) ||
    parseInstructionIsoDate(rec?.date_of_instructions) ||
    parseInstructionIsoDate(rec?.instruction_date) ||
    parseInstructionIsoDate(rec?.date_of_receipt)
  );
}

export function getRecordDerivedPeriod(rec: Record<string, any>): {
  month_sheet: string;
  record_year: number | undefined;
  isoDate: string;
} {
  return derivePeriodFromInstructionDate(
    rec?.date_of_instruction ?? rec?.date_of_instructions ?? rec?.instruction_date,
    rec?.date_of_receipt,
    rec?.month_sheet,
    rec?.record_year
  );
}

export function matchesMortgagePeriodFilters(
  rec: Record<string, any>,
  filters: MortgagePeriodFilterOptions
): boolean {
  const targetMonth = normalizeCanonicalMonthName(
    filters.month !== undefined && filters.month !== null ? String(filters.month) : ''
  );
  const targetYearNum =
    filters.year !== undefined && filters.year !== null && String(filters.year).trim() !== ''
      ? Number(filters.year)
      : NaN;
  const dateFrom = parseInstructionIsoDate(filters.dateFrom);
  const dateTo = parseInstructionIsoDate(filters.dateTo);

  const period = getRecordDerivedPeriod(rec);

  if (targetYearNum && Number.isFinite(targetYearNum)) {
    if (!period.record_year || Number(period.record_year) !== targetYearNum) {
      return false;
    }
  }

  if (targetMonth) {
    if (!period.month_sheet || period.month_sheet.toLowerCase() !== targetMonth.toLowerCase()) {
      return false;
    }
  }

  if (dateFrom || dateTo) {
    if (!period.isoDate) return false;
    if (dateFrom && period.isoDate < dateFrom) return false;
    if (dateTo && period.isoDate > dateTo) return false;
  }

  return true;
}

export function extractAvailableMortgageYears(records: Array<Record<string, any>>): number[] {
  const years = new Set<number>();
  const currentYear = new Date().getFullYear();
  for (let y = currentYear; y >= Math.max(2019, currentYear - 6); y -= 1) {
    years.add(y);
  }
  records.forEach((rec) => {
    const derived = getRecordDerivedPeriod(rec);
    if (derived.record_year && derived.record_year >= 1990 && derived.record_year <= 2100) {
      years.add(derived.record_year);
    }
  });
  return Array.from(years).sort((a, b) => b - a);
}

const normalizeWhitespace = (raw?: any): string =>
  String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ');

const normalizeBranchText = (raw?: any): string => normalizeWhitespace(raw).toLowerCase();

export function resolveKnownMkOfficeKey(
  branchId?: any,
  branchName?: any
): string | null {
  const cleanId = normalizeWhitespace(branchId);
  const cleanName = normalizeWhitespace(branchName);
  if (cleanId && CANONICAL_BRANCH_REGISTRY[cleanId]) {
    return cleanId;
  }
  if (cleanId && cleanId.startsWith('br-')) {
    return cleanId.toLowerCase();
  }
  const combined = `${cleanName} ${cleanId}`.toLowerCase().trim();
  if (!combined) return null;
  if (combined.includes('fort') || combined.includes('portal') || /\bftp\b/.test(combined)) {
    return 'ftp-reg';
  }
  if (combined.includes('mbarara') || /\bmbr\b/.test(combined)) {
    return 'mbr-reg';
  }
  if (combined.includes('masaka') || /\bmsk\b/.test(combined)) {
    return 'msk-reg';
  }
  if (combined.includes('jinja') || /\bjnj\b/.test(combined)) {
    return 'jnj-reg';
  }
  if (combined.includes('gulu') || /\bglu\b/.test(combined)) {
    return 'glu-reg';
  }
  if (combined.includes('masindi') || /\bmsn\b/.test(combined)) {
    return 'msn-reg';
  }
  if (
    combined.includes('kampala') ||
    combined.includes('head office') ||
    /\bhq\b/.test(combined) ||
    /\bkla\b/.test(combined)
  ) {
    return 'kla-hq';
  }
  return null;
}

export function resolveMkOfficeDisplayLabel(
  branchId?: any,
  branchName?: any
): string {
  const knownKey = resolveKnownMkOfficeKey(branchId, branchName);
  if (knownKey && CANONICAL_BRANCH_REGISTRY[knownKey]) {
    return CANONICAL_BRANCH_REGISTRY[knownKey].name;
  }
  return normalizeWhitespace(branchName || branchId);
}

export function extractDistinctMkOffices(
  records: Array<Record<string, any>>,
  systemBranches: Array<{ id?: string; name?: string; branch_name?: string }> = [],
  extraLabels: string[] = []
): string[] {
  const byKey = new Map<string, string>();

  const registerOffice = (rawId?: any, rawName?: any) => {
    const label = resolveMkOfficeDisplayLabel(rawId, rawName);
    if (!label) return;
    const knownKey = resolveKnownMkOfficeKey(rawId, rawName);
    const mapKey = knownKey || `label:${normalizeBranchText(label)}`;
    if (!byKey.has(mapKey)) {
      byKey.set(mapKey, label);
    }
  };

  systemBranches.forEach((b) => {
    if (!b) return;
    registerOffice(b.id, b.branch_name || b.name);
  });

  extraLabels.forEach((label) => {
    registerOffice('', label);
  });

  records.forEach((rec) => {
    if (!rec) return;
    const recName = rec.firm_branch_station || rec.branch_name || '';
    const recId = rec.branch_id || '';
    if (normalizeWhitespace(recName) || normalizeWhitespace(recId)) {
      registerOffice(recId, recName);
    }
  });

  return Array.from(byKey.values());
}

export function matchesMkOfficeFilter(
  rec: Record<string, any>,
  mkOffice?: string
): boolean {
  const targetClean = normalizeWhitespace(mkOffice);
  if (!targetClean || targetClean.toLowerCase() === 'all') return true;

  const targetKnownKey = resolveKnownMkOfficeKey(targetClean, targetClean);
  const recName = normalizeWhitespace(rec?.firm_branch_station || rec?.branch_name);
  const recId = normalizeWhitespace(rec?.branch_id);

  if (!recName && !recId) return false;

  if (targetKnownKey) {
    const recKnownKey = resolveKnownMkOfficeKey(recId, recName);
    if (recKnownKey && recKnownKey === targetKnownKey) {
      return true;
    }
  }

  const targetLower = targetClean.toLowerCase();
  return Boolean(
    (recName && recName.toLowerCase() === targetLower) ||
      (recId && recId.toLowerCase() === targetLower)
  );
}

export function normalizeBankBranchLabel(raw?: any): string {
  return normalizeWhitespace(raw);
}

export function mergeDistinctBankBranches(
  ...lists: Array<Array<string | null | undefined> | undefined>
): string[] {
  const byLower = new Map<string, string>();
  lists.forEach((list) => {
    if (!Array.isArray(list)) return;
    list.forEach((item) => {
      const clean = normalizeWhitespace(item);
      if (!clean) return;
      const key = clean.toLowerCase();
      const existing = byLower.get(key);
      if (!existing) {
        byLower.set(key, clean);
      } else if (existing === existing.toLowerCase() && clean !== clean.toLowerCase()) {
        byLower.set(key, clean);
      }
    });
  });
  return Array.from(byLower.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' })
  );
}

export function canonicalizeBankBranch(
  raw?: any,
  existingBranches: string[] = []
): string {
  const clean = normalizeWhitespace(raw);
  if (!clean) return '';
  const targetLower = clean.toLowerCase();
  const matched = existingBranches.find(
    (b) => normalizeWhitespace(b).toLowerCase() === targetLower
  );
  return matched ? normalizeWhitespace(matched) : clean;
}

export function extractDistinctBankBranches(
  records: Array<Record<string, any>>,
  extraBranches: string[] = []
): string[] {
  return mergeDistinctBankBranches(
    extraBranches,
    records.map((rec) => rec?.bank_branch_station)
  );
}

export function matchesBankBranchFilter(
  rec: Record<string, any>,
  bankBranch?: string
): boolean {
  const target = normalizeBranchText(bankBranch);
  if (!target || target === 'all') return true;
  const recBranch = normalizeBranchText(rec?.bank_branch_station);
  return Boolean(recBranch && recBranch === target);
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
  'prns not captured by clerk',
  'prn not captured by clerk',
  'prns not captured',
  'prn not captured',
  'not captured by clerk',
  'not captured',
]);

export function isPaymentStatusValue(raw: any): boolean {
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
}

export function isPlaceholderPrn(raw: any): boolean {
  if (raw === null || raw === undefined) return true;
  const cleaned = String(raw)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!cleaned) return true;
  if (isPaymentStatusValue(cleaned)) return true;
  const compactSlash = cleaned.replace(/\s*\/\s*/g, '/');
  const trimmedPunct = cleaned.replace(/[.!?:;]+$/g, '').trim();
  if (
    IGNORED_PRN_TOKENS.has(cleaned) ||
    IGNORED_PRN_TOKENS.has(compactSlash) ||
    IGNORED_PRN_TOKENS.has(trimmedPunct)
  ) {
    return true;
  }
  if (/\bprns?\s+not\s+captured(?:\s+by\s+clerk)?\b/i.test(cleaned)) {
    return true;
  }
  if (/^not\s+captured(?:\s+by\s+clerk)?$/i.test(trimmedPunct)) {
    return true;
  }
  if (/^[-–—_./\\,\s]+$/.test(cleaned)) {
    return true;
  }
  return false;
}

export function extractNormalizedPrnTokens(rawPrn: any): string[] {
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
}

export const PRN_PAYMENT_STATUS_OPTIONS = ['Verified', 'Unverified'] as const;
export type PrnPaymentStatus = '' | (typeof PRN_PAYMENT_STATUS_OPTIONS)[number];

export function normalizePrnPaymentStatus(raw?: any): PrnPaymentStatus {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (!clean) return '';
  if (
    clean === 'unverified' ||
    clean === 'not verified' ||
    clean === 'un-verified' ||
    clean.includes('unverif')
  ) {
    return 'Unverified';
  }
  if (
    clean === 'verified' ||
    clean === 'verif' ||
    clean === 'yes' ||
    clean === 'confirmed'
  ) {
    return 'Verified';
  }
  return '';
}

/**
 * Extracts only the explicitly stored PRN status on a record (without deriving from PRN presence).
 */
export function extractExplicitRecordPrnStatus(
  rec?: Record<string, any> | null
): PrnPaymentStatus {
  if (!rec || typeof rec !== 'object') return '';
  const meta =
    rec.metadata && typeof rec.metadata === 'object' ? rec.metadata : {};
  const bsd =
    rec.bank_specific_data && typeof rec.bank_specific_data === 'object'
      ? rec.bank_specific_data
      : {};
  return normalizePrnPaymentStatus(
    rec.prn_status ||
      rec.PRN_Status ||
      rec.payment_status_prn ||
      meta.prn_status ||
      meta.PRN_Status ||
      meta.payment_status_prn ||
      bsd.prn_status ||
      bsd.PRN_Status ||
      bsd.payment_status_prn
  );
}

/**
 * Derives effective PRN_Status / prn_status from PRN presence and explicit override:
 * - When PRN is blank or a placeholder ("-", "n/a", "na", "nil", "none", "null", "paid", "unpaid",
 *   "prns not captured by clerk", etc.) -> ALWAYS returns "Unverified".
 * - When a valid non-empty, non-placeholder PRN is present -> returns explicit "Verified" / "Unverified"
 *   if provided, otherwise defaults to "Verified".
 */
export function resolveEffectivePrnStatus(
  rawPrn: any,
  rawStatus?: any
): 'Verified' | 'Unverified' {
  if (extractNormalizedPrnTokens(rawPrn).length === 0) {
    return 'Unverified';
  }
  return normalizePrnPaymentStatus(rawStatus) || 'Verified';
}

/**
 * Returns the effective display/filter/export PRN status for a record, derived from PRN presence
 * ("Verified" when a valid PRN is present unless explicitly marked "Unverified"; "Unverified" when PRN is blank/placeholder).
 */
export function extractRecordPrnStatus(rec?: Record<string, any> | null): PrnPaymentStatus {
  if (!rec || typeof rec !== 'object') return '';
  const meta =
    rec.metadata && typeof rec.metadata === 'object' ? rec.metadata : {};
  const rawPrn = rec.prn ?? rec.PRN ?? meta.prn ?? '';
  return resolveEffectivePrnStatus(rawPrn, extractExplicitRecordPrnStatus(rec));
}

export function matchesPaymentStatusPrnFilter(
  rec: Record<string, any>,
  paymentStatusPrn?: string
): boolean {
  const rawFilter = String(paymentStatusPrn ?? '').trim();
  if (!rawFilter || rawFilter.toLowerCase() === 'all') return true;
  const recStatus = extractRecordPrnStatus(rec);
  if (rawFilter.toLowerCase() === 'unset' || rawFilter.toLowerCase() === 'empty') {
    return !recStatus;
  }
  const target = normalizePrnPaymentStatus(rawFilter);
  if (!target) return true;
  return recStatus === target;
}

export function formatActivePeriodSummary(filters: {
  month?: string;
  year?: string | number;
  dateFrom?: string;
  dateTo?: string;
  mkOffice?: string;
  bankBranch?: string;
  prnStatus?: string;
  paymentStatusPrn?: string;
  search?: string;
}): string {
  const parts: string[] = [];
  if (filters.mkOffice) parts.push(`MK Office: ${filters.mkOffice}`);
  if (filters.bankBranch) parts.push(`Bank Branch: ${filters.bankBranch}`);
  const activePrnStatus = filters.prnStatus || filters.paymentStatusPrn;
  if (activePrnStatus) parts.push(`PRN Status: ${activePrnStatus}`);
  if (filters.month) parts.push(`Month: ${filters.month}`);
  if (filters.year) parts.push(`Year: ${filters.year}`);
  if (filters.dateFrom && filters.dateTo) {
    parts.push(`Dates: ${filters.dateFrom} to ${filters.dateTo}`);
  } else if (filters.dateFrom) {
    parts.push(`From: ${filters.dateFrom}`);
  } else if (filters.dateTo) {
    parts.push(`To: ${filters.dateTo}`);
  }
  if (filters.search) parts.push(`Search: "${filters.search}"`);
  return parts.length > 0 ? parts.join(' · ') : 'All Recorded Periods';
}
