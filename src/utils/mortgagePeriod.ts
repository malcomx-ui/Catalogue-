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

export function formatActivePeriodSummary(filters: {
  month?: string;
  year?: string | number;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
}): string {
  const parts: string[] = [];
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
