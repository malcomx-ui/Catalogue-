import type { CaseItem } from '../types';

export const EAT_TIME_ZONE = 'Africa/Kampala';
export const UPCOMING_CASES_LIMIT = 3;

export interface ParsedHearingDate {
  /** Canonical calendar date key in YYYY-MM-DD (EAT / Africa/Kampala calendar terms) */
  dateKey: string;
  /** Numeric timestamp for deterministic ascending sort */
  sortTs: number;
  /** Timezone-safe display label (e.g. "28 Nov 2026") */
  formatted: string;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function buildDateKey(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatCalendarDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, d));
  return utcDate.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Returns today's calendar date key (`YYYY-MM-DD`) in EAT (`Africa/Kampala`),
 * falling back cleanly to the host local calendar date if Intl timeZone support is unavailable.
 */
export function getTodayEatDateKey(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: EAT_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  } catch {
    // Fallback to local calendar date
  }
  return buildDateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/**
 * Parses a case Hearing Date value cleanly without UTC/local day-shift bugs.
 * Supports:
 * - Date-only strings (`YYYY-MM-DD`)
 * - PocketBase date strings (`YYYY-MM-DD 00:00:00.000Z` / `YYYY-MM-DDT00:00:00.000Z`)
 * - Full ISO datetime strings with timezone (`YYYY-MM-DDTHH:mm:ss+03:00`, `...Z`) resolved in `Africa/Kampala`
 * - Datetime strings without timezone (`YYYY-MM-DD HH:mm:ss`, `YYYY-MM-DDTHH:mm`)
 * Returns `null` for empty, placeholder, or invalid date values.
 */
export function parseHearingDate(raw?: unknown): ParsedHearingDate | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (
    lower === 'null' ||
    lower === 'undefined' ||
    lower === 'tbd' ||
    lower === 'n/a' ||
    lower === 'none' ||
    lower === 'invalid date'
  ) {
    return null;
  }

  // 1. Date-only YYYY-MM-DD or midnight UTC/local (e.g. PocketBase date field "2026-12-03 00:00:00.000Z")
  const dateOnlyOrMidnight = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?)?$/i
  );
  if (dateOnlyOrMidnight) {
    const year = Number(dateOnlyOrMidnight[1]);
    const month = Number(dateOnlyOrMidnight[2]);
    const day = Number(dateOnlyOrMidnight[3]);
    if (!isValidCalendarDate(year, month, day)) return null;
    const dateKey = buildDateKey(year, month, day);
    return {
      dateKey,
      sortTs: Date.UTC(year, month - 1, day),
      formatted: formatCalendarDateKey(dateKey),
    };
  }

  // 2. ISO / PocketBase datetime with explicit timezone (Z or ±HH:MM / ±HHMM)
  const isoWithTz = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i
  );
  if (isoWithTz) {
    const normalizedIso = `${isoWithTz[1]}-${isoWithTz[2]}-${isoWithTz[3]}T${isoWithTz[4]}:${isoWithTz[5]}:${isoWithTz[6] || '00'}${isoWithTz[7]}`;
    const parsed = new Date(normalizedIso);
    if (Number.isNaN(parsed.getTime())) return null;
    const dateKey = getTodayEatDateKey(parsed);
    return {
      dateKey,
      sortTs: parsed.getTime(),
      formatted: formatCalendarDateKey(dateKey),
    };
  }

  // 3. Datetime without explicit timezone (treat wall-clock calendar date as EAT)
  const localIso = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/
  );
  if (localIso) {
    const year = Number(localIso[1]);
    const month = Number(localIso[2]);
    const day = Number(localIso[3]);
    const hour = Number(localIso[4]);
    const minute = Number(localIso[5]);
    const second = Number(localIso[6] || '0');
    if (!isValidCalendarDate(year, month, day)) return null;
    if (hour > 23 || minute > 59 || second > 59) return null;
    const dateKey = buildDateKey(year, month, day);
    return {
      dateKey,
      // EAT is UTC+3
      sortTs: Date.UTC(year, month - 1, day, hour, minute, second) - 3 * 60 * 60 * 1000,
      formatted: formatCalendarDateKey(dateKey),
    };
  }

  // 4. Fallback for other parseable date strings (e.g. "28 Nov 2026")
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const dateKey = getTodayEatDateKey(parsed);
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!isValidCalendarDate(y, m, d)) return null;
  return {
    dateKey,
    sortTs: parsed.getTime(),
    formatted: formatCalendarDateKey(dateKey),
  };
}

/**
 * Reads strictly from the case's Hearing Date field (`hearing_date` / `next_hearing_date` / `nextHearingDate`).
 */
export function getCaseHearingDateRaw(c: CaseItem | Record<string, any> | null | undefined): string {
  if (!c) return '';
  const raw = c.hearing_date || (c as any).next_hearing_date || c.nextHearingDate || '';
  return typeof raw === 'string' ? raw.trim() : String(raw || '').trim();
}

export interface UpcomingCaseSelection {
  caseItem: CaseItem;
  hearing: ParsedHearingDate;
}

/**
 * Derives at most `limit` (default 3) nearest upcoming cases strictly from each case's Hearing Date:
 * - Excludes records without a valid hearing date
 * - Excludes records whose hearing date is strictly before today's EAT (`Africa/Kampala`) calendar date
 * - Sorts ascending by Hearing Date (soonest first)
 * - Caps strictly to `.slice(0, limit)`
 */
export function selectUpcomingCases(
  cases: CaseItem[],
  options?: {
    limit?: number;
    now?: Date;
    predicate?: (c: CaseItem) => boolean;
  }
): UpcomingCaseSelection[] {
  const limit = options?.limit ?? UPCOMING_CASES_LIMIT;
  const todayKey = getTodayEatDateKey(options?.now);
  const predicate = options?.predicate;

  const eligible: UpcomingCaseSelection[] = [];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    if (!c) continue;
    if (predicate && !predicate(c)) continue;

    const rawHearingDate = getCaseHearingDateRaw(c);
    if (!rawHearingDate) continue;

    const parsed = parseHearingDate(rawHearingDate);
    if (!parsed) continue;
    if (parsed.dateKey < todayKey) continue;

    eligible.push({ caseItem: c, hearing: parsed });
  }

  eligible.sort((a, b) => {
    if (a.hearing.dateKey !== b.hearing.dateKey) {
      return a.hearing.dateKey < b.hearing.dateKey ? -1 : 1;
    }
    return a.hearing.sortTs - b.hearing.sortTs;
  });

  return eligible.slice(0, limit);
}
