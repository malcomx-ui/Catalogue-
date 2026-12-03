import { EAT_TIME_ZONE } from './upcomingCases';

/**
 * Candidate date-of-birth property names found across PocketBase collections
 * (`employees`, `users`), frontend forms, types, and local overrides.
 */
export const DOB_CANDIDATE_KEYS = [
  'date_of_birth',
  'birth_date',
  'dob',
  'birthday',
  'dateOfBirth',
  'birthDate',
  'birthdate',
  'birthDay',
  'birth_day',
  'dob_iso',
  'date_of_birth_iso',
] as const;

export type DobCandidateKey = (typeof DOB_CANDIDATE_KEYS)[number];

const NESTED_DOB_CONTAINER_KEYS = [
  'employee',
  'hrEmployee',
  'hr_employee',
  'profile',
  'user',
  'staff',
  'personal',
  'personal_info',
  'personalInfo',
  'metadata',
  'meta',
  'expand',
] as const;

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const LONG_MONTHS = [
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

export interface BirthDateParts {
  year: number;
  month: number; // 1–12
  day: number; // 1–31
}

export interface ParsedCalendarDob extends BirthDateParts {
  iso: string; // YYYY-MM-DD
}

/**
 * Formats calendar `{ year, month, day }` parts into `"YYYY-MM-DD"` strictly
 * without `.toISOString()` or UTC conversions.
 */
export function formatCalendarIsoDate(parts: BirthDateParts | null | undefined): string | null {
  if (!parts) return null;
  const validated = validateBirthDateParts(parts.year, parts.month, parts.day);
  if (!validated) return null;
  return `${String(validated.year).padStart(4, '0')}-${String(validated.month).padStart(2, '0')}-${String(validated.day).padStart(2, '0')}`;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function getDaysInCalendarMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function validateBirthDateParts(year: number, month: number, day: number): BirthDateParts | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1900 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > getDaysInCalendarMonth(year, month)
  ) {
    return null;
  }
  return { year, month, day };
}

function extractEatPartsFromDateObject(date: Date): BirthDateParts | null {
  if (Number.isNaN(date.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: EAT_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = Number(parts.find((p) => p.type === 'year')?.value);
    const m = Number(parts.find((p) => p.type === 'month')?.value);
    const d = Number(parts.find((p) => p.type === 'day')?.value);
    return validateBirthDateParts(y, m, d);
  } catch {
    // EAT is UTC+3 (no DST); shift safely in UTC milliseconds rather than host timezone
    const eatMs = date.getTime() + 3 * 60 * 60 * 1000;
    const shifted = new Date(eatMs);
    return validateBirthDateParts(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth() + 1,
      shifted.getUTCDate()
    );
  }
}

function isBirthDatePartsObject(value: unknown): value is BirthDateParts {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    typeof (value as any).year === 'number' &&
    typeof (value as any).month === 'number' &&
    typeof (value as any).day === 'number'
  );
}

/**
 * Extracts calendar `{ year, month, day }` (1-based `month` 1–12 and `day` 1–31)
 * without UTC timezone day/month shift bugs:
 * - Reads leading `YYYY-MM-DD` parts directly from date / ISO / PocketBase datetime strings
 * - Parses `DD/MM/YYYY` and `DD-MM-YYYY` calendar strings directly
 * - Formats `Date` objects in `Africa/Kampala` (EAT) rather than calling `.toISOString()`
 */
export function extractBirthDateParts(raw?: unknown): BirthDateParts | null {
  if (raw === null || raw === undefined) return null;

  if (isBirthDatePartsObject(raw)) {
    return validateBirthDateParts(raw.year, raw.month, raw.day);
  }

  if (raw instanceof Date) {
    return extractEatPartsFromDateObject(raw);
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || Math.abs(raw) < 86400000) return null;
    return extractEatPartsFromDateObject(new Date(raw));
  }

  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (
    lower === 'null' ||
    lower === 'undefined' ||
    lower === 'n/a' ||
    lower === 'none' ||
    lower === '—' ||
    lower === '-'
  ) {
    return null;
  }

  // 1. ISO date or PocketBase datetime: YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD or with time/timezone
  const isoDateTimeMatch = trimmed.match(
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i
  );
  if (isoDateTimeMatch) {
    const year = Number(isoDateTimeMatch[1]);
    const month = Number(isoDateTimeMatch[2]);
    const day = Number(isoDateTimeMatch[3]);
    const hourStr = isoDateTimeMatch[4];
    const minStr = isoDateTimeMatch[5];
    const secStr = isoDateTimeMatch[6];
    const tzStr = isoDateTimeMatch[7];

    // If an explicit timezone is present and time is non-midnight (e.g. "1992-12-02 21:00:00.000Z"
    // representing midnight EAT "1992-12-03 00:00:00+03:00") or has a non-Z offset, resolve in EAT
    // so EAT dates stored as UTC timestamps never shift backward by 1 day.
    if (tzStr) {
      const hour = Number(hourStr ?? 0);
      const min = Number(minStr ?? 0);
      const sec = Number(secStr ?? 0);
      const isUtcMidnight =
        tzStr.toUpperCase() === 'Z' && hour === 0 && min === 0 && sec === 0;
      if (!isUtcMidnight) {
        const isoNormalized = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}${tzStr.toUpperCase() === 'Z' ? 'Z' : tzStr}`;
        const parsedTs = new Date(isoNormalized);
        if (!Number.isNaN(parsedTs.getTime())) {
          const eatParts = extractEatPartsFromDateObject(parsedTs);
          if (eatParts) return eatParts;
        }
      }
    }

    return validateBirthDateParts(year, month, day);
  }

  // Fallback for ISO prefix followed by trailing metadata text
  const isoPrefix = trimmed.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T\s])/);
  if (isoPrefix) {
    return validateBirthDateParts(
      Number(isoPrefix[1]),
      Number(isoPrefix[2]),
      Number(isoPrefix[3])
    );
  }

  // 2. East Africa / UK day-first format: DD/MM/YYYY, DD-MM-YYYY, or DD.MM.YYYY
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (dmyMatch) {
    const first = Number(dmyMatch[1]);
    const second = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    const dayFirst = validateBirthDateParts(year, second, first);
    if (dayFirst) return dayFirst;
    return validateBirthDateParts(year, first, second);
  }

  // 3. Natural calendar strings (e.g., "10 Dec 1985", "3rd Dec 1985", "December 10, 1985")
  const resolveMonthIndex = (token: string): number => {
    const clean = token.replace(/\.$/, '').toLowerCase();
    return LONG_MONTHS.findIndex(
      (m, idx) => m.toLowerCase() === clean || SHORT_MONTHS[idx].toLowerCase() === clean
    );
  };

  const dayMonthYearMatch = trimmed.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9}\.?),?\s+(\d{4})$/i);
  if (dayMonthYearMatch) {
    const day = Number(dayMonthYearMatch[1]);
    const year = Number(dayMonthYearMatch[3]);
    const monthIdx = resolveMonthIndex(dayMonthYearMatch[2]);
    if (monthIdx >= 0) {
      return validateBirthDateParts(year, monthIdx + 1, day);
    }
  }

  const monthDayYearMatch = trimmed.match(/^([A-Za-z]{3,9}\.?)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i);
  if (monthDayYearMatch) {
    const monthIdx = resolveMonthIndex(monthDayYearMatch[1]);
    const day = Number(monthDayYearMatch[2]);
    const year = Number(monthDayYearMatch[3]);
    if (monthIdx >= 0) {
      return validateBirthDateParts(year, monthIdx + 1, day);
    }
  }

  // 4. Month-day-only birthday formats without year (e.g. "12-03", "03 Dec", "Dec 3", "December 3rd")
  const monthDayIsoMatch = trimmed.match(/^(\d{1,2})-(\d{1,2})$/);
  if (monthDayIsoMatch) {
    const month = Number(monthDayIsoMatch[1]);
    const day = Number(monthDayIsoMatch[2]);
    const monthFirst = validateBirthDateParts(2000, month, day);
    if (monthFirst) return monthFirst;
    return validateBirthDateParts(2000, day, month);
  }

  const dayMonthOnlyMatch = trimmed.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9}\.?)$/i);
  if (dayMonthOnlyMatch) {
    const day = Number(dayMonthOnlyMatch[1]);
    const monthIdx = resolveMonthIndex(dayMonthOnlyMatch[2]);
    if (monthIdx >= 0) {
      return validateBirthDateParts(2000, monthIdx + 1, day);
    }
  }

  const monthDayOnlyMatch = trimmed.match(/^([A-Za-z]{3,9}\.?)\s+(\d{1,2})(?:st|nd|rd|th)?$/i);
  if (monthDayOnlyMatch) {
    const monthIdx = resolveMonthIndex(monthDayOnlyMatch[1]);
    const day = Number(monthDayOnlyMatch[2]);
    if (monthIdx >= 0) {
      return validateBirthDateParts(2000, monthIdx + 1, day);
    }
  }

  // 5. Fallback for other Date-parseable values using Africa/Kampala
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return extractEatPartsFromDateObject(parsed);
}

/**
 * Parses a date-of-birth value into `{ year, month, day, iso }` strictly without
 * UTC timezone day/month shift bugs.
 */
export function parseCalendarDob(raw?: unknown): ParsedCalendarDob | null {
  const parts = extractBirthDateParts(raw);
  if (!parts) return null;
  const iso = formatCalendarIsoDate(parts);
  if (!iso) return null;
  return { ...parts, iso };
}

/**
 * Formats any supported birth-date input (string, `Date`, or `BirthDateParts`)
 * to `"YYYY-MM-DD"` safely without `.toISOString()`.
 */
export function formatBirthDateIso(raw?: unknown): string | null {
  const parts = extractBirthDateParts(raw);
  return formatCalendarIsoDate(parts);
}

export const UPCOMING_BIRTHDAYS_WINDOW_DAYS = 10;

/**
 * Computes the exact number of calendar days (0..366) from today in `Africa/Kampala` (EAT)
 * until a birth date's next occurrence, handling month/year rollovers and Feb 29 cleanly.
 * Returns `null` if the birth date is missing or invalid.
 */
export function getDaysUntilNextBirthdayEat(
  raw?: unknown,
  now: Date = new Date()
): number | null {
  const birth = extractBirthDateParts(raw);
  const today = extractEatPartsFromDateObject(now);
  if (!birth || !today) return null;

  const safeDay = (year: number, month: number, day: number): number => {
    if (month === 2 && day === 29 && !isLeapYear(year)) return 28;
    return day;
  };

  const todayUtcMs = Date.UTC(today.year, today.month - 1, today.day);
  let nextUtcMs = Date.UTC(
    today.year,
    birth.month - 1,
    safeDay(today.year, birth.month, birth.day)
  );
  if (nextUtcMs < todayUtcMs) {
    nextUtcMs = Date.UTC(
      today.year + 1,
      birth.month - 1,
      safeDay(today.year + 1, birth.month, birth.day)
    );
  }
  return Math.round((nextUtcMs - todayUtcMs) / (1000 * 60 * 60 * 24));
}

/**
 * Checks whether a birth date's calendar `(month, day)` occurs within `[0, windowDays]`
 * calendar days from today in `Africa/Kampala` (EAT), including month/year rollovers
 * (e.g., late November into early December or late December into early January).
 */
export function isBirthDateWithinNextDays(
  raw?: unknown,
  windowDays: number = UPCOMING_BIRTHDAYS_WINDOW_DAYS,
  now: Date = new Date()
): boolean {
  const days = getDaysUntilNextBirthdayEat(raw, now);
  return days !== null && days >= 0 && days <= windowDays;
}

/**
 * Checks whether a birth date matches a target calendar month (1–12).
 * Defaults to the current calendar month in `Africa/Kampala` when `targetMonth` is omitted.
 */
export function isBirthDateInMonth(
  raw?: unknown,
  targetMonth?: number,
  now: Date = new Date()
): boolean {
  const parts = extractBirthDateParts(raw);
  if (!parts) return false;
  const resolvedTargetMonth =
    typeof targetMonth === 'number' && Number.isInteger(targetMonth)
      ? targetMonth
      : extractEatPartsFromDateObject(now)?.month;
  if (!resolvedTargetMonth || resolvedTargetMonth < 1 || resolvedTargetMonth > 12) {
    return false;
  }
  return parts.month === resolvedTargetMonth;
}

/**
 * For HR tables & profiles: e.g. "10 Dec 1985" (or long style "10 December 1985").
 * Returns "—" when missing or invalid.
 */
export function formatHrBirthDate(
  parts: BirthDateParts | null | undefined,
  style: 'short' | 'long' = 'short'
): string {
  if (!parts) return '—';
  const monthLabel =
    style === 'long' ? LONG_MONTHS[parts.month - 1] : SHORT_MONTHS[parts.month - 1];
  if (!monthLabel) return '—';
  return `${parts.day} ${monthLabel} ${parts.year}`;
}

/**
 * For Birthday cards: e.g. "28 Nov" or "November 28".
 */
export function formatBirthdayCardDate(
  parts: BirthDateParts | null | undefined,
  style: 'short' | 'long' = 'short'
): string {
  if (!parts) return '';
  if (style === 'long') {
    const longMonth = LONG_MONTHS[parts.month - 1];
    return longMonth ? `${longMonth} ${parts.day}` : '';
  }
  const shortMonth = SHORT_MONTHS[parts.month - 1];
  return shortMonth ? `${parts.day} ${shortMonth}` : '';
}

/**
 * Normalizes any DOB value to canonical `YYYY-MM-DD` (or `null` when unset/invalid).
 */
export function normalizeDobIsoValue(raw?: unknown): string | null {
  return formatBirthDateIso(raw);
}

/**
 * Checks whether a record explicitly defines any DOB candidate key (even if cleared to `null` or `""`).
 */
export function hasExplicitDobField(record?: Record<string, any> | null): boolean {
  if (!record || typeof record !== 'object') return false;
  return DOB_CANDIDATE_KEYS.some((key) => record[key] !== undefined);
}

/**
 * Extracts the raw explicit DOB value from a partial update payload across all candidate keys.
 * Returns `{ present: false, value: null }` if none of the candidate keys were provided.
 */
export function extractExplicitDobUpdate(
  record?: Record<string, any> | null
): { present: boolean; value: string | null } {
  if (!record || typeof record !== 'object') {
    return { present: false, value: null };
  }
  for (const key of DOB_CANDIDATE_KEYS) {
    if (record[key] !== undefined) {
      return {
        present: true,
        value: normalizeDobIsoValue(record[key]),
      };
    }
  }
  return { present: false, value: null };
}

/**
 * Reads the first valid normalized `YYYY-MM-DD` date of birth across one or more candidate records,
 * checking all supported candidate keys (`date_of_birth`, `birth_date`, `dob`, `birthday`,
 * `dateOfBirth`, `birthDate`) in priority order.
 */
function extractDobFromObjectWithDepth(
  record: Record<string, any> | null | undefined,
  depth: number,
  seen: Set<object>
): string | null {
  if (!record || typeof record !== 'object' || seen.has(record)) return null;
  seen.add(record);

  for (const key of DOB_CANDIDATE_KEYS) {
    const normalized = normalizeDobIsoValue(record[key]);
    if (normalized) return normalized;
  }

  if (depth >= 2) return null;

  for (const containerKey of NESTED_DOB_CONTAINER_KEYS) {
    const nested = record[containerKey];
    if (!nested || typeof nested !== 'object') continue;
    if (containerKey === 'expand') {
      for (const expandedVal of Object.values(nested)) {
        if (expandedVal && typeof expandedVal === 'object') {
          const found = extractDobFromObjectWithDepth(expandedVal as Record<string, any>, depth + 1, seen);
          if (found) return found;
        }
      }
      continue;
    }
    const found = extractDobFromObjectWithDepth(nested as Record<string, any>, depth + 1, seen);
    if (found) return found;
  }

  return null;
}

export function extractDobFromRecord(
  ...records: Array<Record<string, any> | null | undefined>
): string | null {
  const seen = new Set<object>();
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const found = extractDobFromObjectWithDepth(record, 0, seen);
    if (found) return found;
  }
  return null;
}

/**
 * Formats any DOB value into a clean `YYYY-MM-DD` string for `<input type="date">`.
 */
export function toDobInputValue(raw?: unknown): string {
  return formatBirthDateIso(raw) ?? '';
}

/**
 * Formats a date-of-birth value strictly from calendar `{ year, month, day }` integers
 * without UTC/local timezone shifts.
 */
export function formatDobDisplay(
  raw?: unknown,
  options?: {
    fallback?: string;
    style?: 'short' | 'long' | 'monthDay' | 'longMonthDay';
  }
): string {
  const fallback = options?.fallback ?? '—';
  const style = options?.style ?? 'short';
  const parts = extractBirthDateParts(raw);
  if (!parts) return fallback;

  if (style === 'monthDay') {
    return formatBirthdayCardDate(parts, 'short') || fallback;
  }
  if (style === 'longMonthDay') {
    return formatBirthdayCardDate(parts, 'long') || fallback;
  }
  if (style === 'long') {
    return formatHrBirthDate(parts, 'long');
  }
  return formatHrBirthDate(parts, 'short');
}

/**
 * Builds a PocketBase persistence patch for a staff date-of-birth update.
 * Always writes canonical `date_of_birth` (plus `birth_date` and any legacy key already present
 * on the target record so PocketBase persists cleanly regardless of schema alias).
 */
export function buildDobPersistencePayload(
  rawDob: unknown,
  existingRecord?: Record<string, any> | null
): Record<string, string | null> {
  const normalized = normalizeDobIsoValue(rawDob);
  const patch: Record<string, string | null> = {
    date_of_birth: normalized,
    birth_date: normalized,
  };
  if (existingRecord && typeof existingRecord === 'object') {
    if ('dob' in existingRecord) {
      patch.dob = normalized;
    }
    if ('birthday' in existingRecord) {
      patch.birthday = normalized;
    }
  }
  return patch;
}
