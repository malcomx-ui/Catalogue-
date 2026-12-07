import {
  loadUnifiedDirectory,
  readCachedUnifiedDirectory,
  type UnifiedStaffMember,
} from '../lib/staffDirectory';
import { isValidPocketBaseId } from '../lib/pocketbase';
import { isPlaceholderFirmStaffRecord } from '../lib/staffEmployeeLink';
import {
  extractBirthDateParts,
  extractDobFromRecord,
  formatBirthdayCardDate,
  formatCalendarIsoDate,
  getDaysUntilNextBirthdayEat,
  isBirthDateInMonth,
  parseCalendarDob,
  UPCOMING_BIRTHDAYS_WINDOW_DAYS,
} from './dob';

export const MONTHLY_BIRTHDAYS_CACHE_PREFIX = 'mk_monthly_staff_birthdays_';

export interface EatDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  yearMonth: string; // YYYY-MM
  dateKey: string; // YYYY-MM-DD
  monthName: string; // e.g. "November"
}

export interface BirthMonthDay {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  iso: string; // YYYY-MM-DD
}

export interface MonthlyBirthdayStaffRecord {
  id: string;
  employeeId: string | null;
  userId: string | null;
  email: string;
  fullName: string;
  firstName: string;
  lastName: string;
  role: string;
  department: string;
  dateOfBirth: string;
  birthMonth: number;
  birthDay: number;
  isUuid: boolean;
}

export interface MonthlyBirthdayCachePayload {
  yearMonth: string;
  year: number;
  month: number;
  generatedAt: string;
  items: MonthlyBirthdayStaffRecord[];
}

const MONTH_NAMES = [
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

const memoryMonthlyCache = new Map<string, MonthlyBirthdayCachePayload>();
const inFlightMonthlyLookups = new Map<string, Promise<MonthlyBirthdayCachePayload>>();

/**
 * Extracts exact calendar date parts in EAT (`Africa/Kampala`) without UTC/local day-or-month shift bugs.
 */
export function getEatDateParts(now: Date = new Date()): EatDateParts {
  const parts = extractBirthDateParts(now);
  const year = parts?.year ?? 2026;
  const month = parts?.month ?? 1;
  const day = parts?.day ?? 1;

  const mm = String(month).padStart(2, '0');
  const yyyy = String(year).padStart(4, '0');
  const dateKey = formatCalendarIsoDate({ year, month, day }) || `${yyyy}-${mm}-${String(day).padStart(2, '0')}`;
  return {
    year,
    month,
    day,
    yearMonth: `${yyyy}-${mm}`,
    dateKey,
    monthName: MONTH_NAMES[month - 1] || 'This Month',
  };
}

/**
 * Returns the month-keyed localStorage cache key: `mk_monthly_staff_birthdays_${YYYY}-${MM}`.
 */
export function getMonthlyStaffBirthdaysCacheKey(now: Date = new Date()): string {
  const { yearMonth } = getEatDateParts(now);
  return `${MONTHLY_BIRTHDAYS_CACHE_PREFIX}${yearMonth}`;
}

/**
 * Parses a DOB string (`YYYY-MM-DD`, `YYYY-MM-DD 00:00:00.000Z`, ISO datetime, `DD/MM/YYYY`, etc.)
 * into calendar `{ year, month, day, iso }` strictly without UTC day/month shift bugs.
 */
export function parseBirthMonthDay(raw?: string | null): BirthMonthDay | null {
  return parseCalendarDob(raw);
}

export function formatBirthdayShortLabel(month: number, day: number): string {
  return formatBirthdayCardDate({ year: 2000, month, day }, 'short') || `${day}/${month}`;
}

function getSafeDayInYear(year: number, month: number, day: number): number {
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  if (month === 2 && day === 29 && !isLeap) return 28;
  return day;
}

/**
 * Computes EAT-safe proximity & display labels for a birthday relative to today in `Africa/Kampala`.
 */
export function computeEatBirthdayStatus(
  dob?: string | null,
  windowDays: number = 3,
  now: Date = new Date()
): {
  isValid: boolean;
  label: string;
  formattedDate: string;
  isToday: boolean;
  isWithinWindow: boolean;
  daysUntil: number;
  isInCurrentMonth: boolean;
  hasPassedThisMonth: boolean;
  birthMonth: number | null;
  birthDay: number | null;
} {
  const parsed = parseBirthMonthDay(dob);
  if (!parsed) {
    return {
      isValid: false,
      label: 'Upcoming',
      formattedDate: 'Upcoming',
      isToday: false,
      isWithinWindow: false,
      daysUntil: 365,
      isInCurrentMonth: false,
      hasPassedThisMonth: false,
      birthMonth: null,
      birthDay: null,
    };
  }

  const eatToday = getEatDateParts(now);
  const safeDayThisYear = getSafeDayInYear(eatToday.year, parsed.month, parsed.day);
  const isInCurrentMonth = isBirthDateInMonth(parsed, eatToday.month, now);
  const hasPassedThisMonth = isInCurrentMonth && safeDayThisYear < eatToday.day;

  const daysUntil = getDaysUntilNextBirthdayEat(parsed, now) ?? 365;
  const occurrenceYear =
    daysUntil === 0 ||
    Date.UTC(eatToday.year, parsed.month - 1, safeDayThisYear) >=
      Date.UTC(eatToday.year, eatToday.month - 1, eatToday.day)
      ? eatToday.year
      : eatToday.year + 1;
  const occurrenceDay = getSafeDayInYear(occurrenceYear, parsed.month, parsed.day);
  const formattedDate = formatBirthdayCardDate(
    { year: parsed.year, month: parsed.month, day: occurrenceDay },
    'short'
  );

  let label = formattedDate;
  if (daysUntil === 0) {
    label = `${formattedDate} (Today)`;
  } else if (daysUntil === 1) {
    label = `${formattedDate} (Tomorrow)`;
  } else if (daysUntil > 1 && daysUntil <= windowDays) {
    label = `${formattedDate} (In ${daysUntil} days)`;
  }

  return {
    isValid: true,
    label,
    formattedDate,
    isToday: daysUntil === 0,
    isWithinWindow: daysUntil >= 0 && daysUntil <= windowDays,
    daysUntil,
    isInCurrentMonth,
    hasPassedThisMonth,
    birthMonth: parsed.month,
    birthDay: parsed.day,
  };
}

function purgeStaleMonthlyBirthdayKeys(activeKey: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(MONTHLY_BIRTHDAYS_CACHE_PREFIX) && k !== activeKey) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // Ignore storage access errors
  }

  for (const key of Array.from(memoryMonthlyCache.keys())) {
    if (key !== activeKey) {
      memoryMonthlyCache.delete(key);
    }
  }
}

function sortMonthlyRecords(
  items: MonthlyBirthdayStaffRecord[],
  now: Date = new Date()
): MonthlyBirthdayStaffRecord[] {
  const { year, day: todayDay } = getEatDateParts(now);
  return [...items].sort((a, b) => {
    const aSafeDay = getSafeDayInYear(year, a.birthMonth, a.birthDay);
    const bSafeDay = getSafeDayInYear(year, b.birthMonth, b.birthDay);
    const aUpcoming = aSafeDay >= todayDay ? 0 : 1;
    const bUpcoming = bSafeDay >= todayDay ? 0 : 1;
    if (aUpcoming !== bUpcoming) return aUpcoming - bUpcoming;
    if (aSafeDay !== bSafeDay) return aSafeDay - bSafeDay;
    return a.fullName.localeCompare(b.fullName);
  });
}

/**
 * Synchronously reads the current calendar month's cached staff birthdays from memory or `localStorage`.
 * Returns `null` if no cache exists yet for the current `YYYY-MM` (e.g. on the 1st of a new month).
 */
export function readMonthlyStaffBirthdaysCache(
  now: Date = new Date()
): MonthlyBirthdayCachePayload | null {
  const { yearMonth, year, month } = getEatDateParts(now);
  const cacheKey = `${MONTHLY_BIRTHDAYS_CACHE_PREFIX}${yearMonth}`;

  const mem = memoryMonthlyCache.get(cacheKey);
  if (mem && mem.yearMonth === yearMonth) {
    return {
      ...mem,
      items: sortMonthlyRecords(
        mem.items.filter((item) => item && !isPlaceholderFirmStaffRecord(item)),
        now
      ),
    };
  }

  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(cacheKey);
    if (!raw) {
      // Month rolled over or first run — purge any old month keys
      purgeStaleMonthlyBirthdayKeys(cacheKey);
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<MonthlyBirthdayCachePayload>;
    if (
      !parsed ||
      parsed.yearMonth !== yearMonth ||
      !Array.isArray(parsed.items)
    ) {
      window.localStorage.removeItem(cacheKey);
      return null;
    }
    const validated: MonthlyBirthdayCachePayload = {
      yearMonth,
      year: parsed.year || year,
      month: parsed.month || month,
      generatedAt: parsed.generatedAt || new Date().toISOString(),
      items: sortMonthlyRecords(
        (parsed.items as MonthlyBirthdayStaffRecord[]).filter(
          (item) => item && !isPlaceholderFirmStaffRecord(item)
        ),
        now
      ),
    };
    memoryMonthlyCache.set(cacheKey, validated);
    purgeStaleMonthlyBirthdayKeys(cacheKey);
    return validated;
  } catch {
    return null;
  }
}

export function writeMonthlyStaffBirthdaysCache(
  items: MonthlyBirthdayStaffRecord[],
  now: Date = new Date()
): MonthlyBirthdayCachePayload {
  const { yearMonth, year, month } = getEatDateParts(now);
  const cacheKey = `${MONTHLY_BIRTHDAYS_CACHE_PREFIX}${yearMonth}`;
  const payload: MonthlyBirthdayCachePayload = {
    yearMonth,
    year,
    month,
    generatedAt: now.toISOString(),
    items: sortMonthlyRecords(
      items.filter((item) => item && !isPlaceholderFirmStaffRecord(item)),
      now
    ),
  };

  memoryMonthlyCache.set(cacheKey, payload);
  purgeStaleMonthlyBirthdayKeys(cacheKey);

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(cacheKey, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }
  return payload;
}

export function invalidateMonthlyStaffBirthdaysCache(now: Date = new Date()): void {
  const cacheKey = getMonthlyStaffBirthdaysCacheKey(now);
  memoryMonthlyCache.delete(cacheKey);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(cacheKey);
    } catch {
      // Ignore storage access errors
    }
  }
}

function isStaffEligibleForBirthdayList(status?: string | null, isSuspended?: boolean): boolean {
  if (isSuspended) return false;
  const s = String(status || '').trim().toLowerCase();
  if (s === 'terminated' || s === 'inactive') return false;
  return true;
}

/**
 * Pure computation: derives deduplicated current-month staff birthdays from unified staff records.
 */
export function computeCurrentMonthStaffBirthdays(
  staff: UnifiedStaffMember[],
  now: Date = new Date()
): MonthlyBirthdayStaffRecord[] {
  const { month: currentMonth } = getEatDateParts(now);
  const dedupe = new Map<string, MonthlyBirthdayStaffRecord>();

  (staff || []).forEach((member) => {
    if (!member) return;
    const rawDob = extractDobFromRecord(member as any);
    if (!rawDob) return;
    if (!isStaffEligibleForBirthdayList(member.status, member.isSuspended)) return;

    const parsedDob = parseBirthMonthDay(rawDob);
    if (!parsedDob || !isBirthDateInMonth(parsedDob, currentMonth, now)) return;

    const primaryId = member.employeeId || member.id || member.userId || member.key;
    const dedupeKey =
      (member.email ? `email:${member.email.toLowerCase()}` : '') ||
      (member.employeeId ? `emp:${member.employeeId}` : '') ||
      (member.userId ? `user:${member.userId}` : '') ||
      member.key;

    if (!dedupeKey || dedupe.has(dedupeKey)) return;

    dedupe.set(dedupeKey, {
      id: primaryId,
      employeeId: member.employeeId || null,
      userId: member.userId || null,
      email: member.email || '',
      fullName: member.fullName,
      firstName: member.firstName,
      lastName: member.lastName,
      role: member.roleTitle || member.jobTitle || 'Firm Staff',
      department: member.department || member.branchName || '',
      dateOfBirth: parsedDob.iso,
      birthMonth: parsedDob.month,
      birthDay: parsedDob.day,
      isUuid: isValidPocketBaseId(primaryId),
    });
  });

  return sortMonthlyRecords(Array.from(dedupe.values()), now);
}

export interface UpcomingWindowBirthdayRecord extends MonthlyBirthdayStaffRecord {
  daysUntil: number;
}

/**
 * Pure synchronous selector: filters deduplicated staff/employees to only those whose
 * birth `(month, day)` occurs within `[0, windowDays]` calendar days from today in
 * `Africa/Kampala` (EAT), including clean month/year rollovers (e.g., late Nov -> early Dec),
 * sorted chronologically from soonest (`0` / Today) to `+windowDays`.
 */
export function computeUpcomingStaffBirthdaysWithinDays(
  sources: {
    unifiedStaff?: UnifiedStaffMember[] | null;
    fallbackUsers?: Array<Record<string, any>> | null;
  },
  windowDays: number = UPCOMING_BIRTHDAYS_WINDOW_DAYS,
  now: Date = new Date()
): UpcomingWindowBirthdayRecord[] {
  const dedupe = new Map<string, UpcomingWindowBirthdayRecord>();

  const registerRecord = (input: {
    id: string;
    employeeId: string | null;
    userId: string | null;
    email: string;
    fullName: string;
    firstName: string;
    lastName: string;
    role: string;
    department: string;
    rawDob: string | null;
    status?: string | null;
    isSuspended?: boolean;
  }) => {
    if (!input.rawDob) return;
    if (!isStaffEligibleForBirthdayList(input.status, input.isSuspended)) return;

    const parsedDob = parseBirthMonthDay(input.rawDob);
    if (!parsedDob) return;

    const daysUntil = getDaysUntilNextBirthdayEat(parsedDob, now);
    if (daysUntil === null || daysUntil < 0 || daysUntil > windowDays) return;

    const normalizedEmail = input.email.trim().toLowerCase();
    const dedupeKey =
      (normalizedEmail ? `email:${normalizedEmail}` : '') ||
      (input.employeeId ? `emp:${input.employeeId}` : '') ||
      (input.userId ? `user:${input.userId}` : '') ||
      `id:${input.id}`;

    if (!dedupeKey || dedupe.has(dedupeKey)) return;

    const primaryId = input.employeeId || input.id || input.userId || normalizedEmail;
    dedupe.set(dedupeKey, {
      id: primaryId,
      employeeId: input.employeeId,
      userId: input.userId,
      email: normalizedEmail,
      fullName: input.fullName,
      firstName: input.firstName,
      lastName: input.lastName,
      role: input.role || 'Firm Staff',
      department: input.department || '',
      dateOfBirth: parsedDob.iso,
      birthMonth: parsedDob.month,
      birthDay: parsedDob.day,
      isUuid: isValidPocketBaseId(primaryId),
      daysUntil,
    });
  };

  (sources.unifiedStaff || []).forEach((member) => {
    if (!member) return;
    registerRecord({
      id: member.employeeId || member.id || member.userId || member.key,
      employeeId: member.employeeId || null,
      userId: member.userId || null,
      email: member.email || '',
      fullName: member.fullName,
      firstName: member.firstName,
      lastName: member.lastName,
      role: member.roleTitle || member.jobTitle || 'Firm Staff',
      department: member.department || member.branchName || '',
      rawDob: extractDobFromRecord(member as any),
      status: member.status,
      isSuspended: member.isSuspended,
    });
  });

  (sources.fallbackUsers || []).forEach((u) => {
    if (!u || isPlaceholderFirmStaffRecord(u)) return;
    const fullName = String(u.name || u.full_name || u.email || '').trim();
    if (!fullName) return;
    const parts = fullName.split(/\s+/).filter(Boolean);
    const employeeId = u.employeeId || u.employee_id || null;
    const userId = u.userId || u.user_id || u.id || null;
    registerRecord({
      id: String(employeeId || userId || u.id || ''),
      employeeId: employeeId ? String(employeeId) : null,
      userId: userId ? String(userId) : null,
      email: String(u.email || ''),
      fullName,
      firstName: parts[0] || fullName,
      lastName: parts.slice(1).join(' '),
      role: String(u.roleTitle || u.role || 'Firm Staff'),
      department: String(u.branchName || u.department || ''),
      rawDob: extractDobFromRecord(u),
      status: u.status || (u.isActive === false ? 'Inactive' : 'Active'),
      isSuspended: Boolean(u.isSuspended),
    });
  });

  return Array.from(dedupe.values()).sort((a, b) => {
    if (a.daysUntil !== b.daysUntil) return a.daysUntil - b.daysUntil;
    return a.fullName.localeCompare(b.fullName);
  });
}

/**
 * Patches the current month's cached birthday list in place immediately after an employee
 * is created or edited in the UI, avoiding a blocking re-fetch while keeping the monthly
 * cache accurate right away.
 */
export function patchMonthlyStaffBirthdaysCacheFromEmployee(
  employee: {
    id?: string | null;
    employeeId?: string | null;
    userId?: string | null;
    email?: string | null;
    fullName?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    role?: string | null;
    department?: string | null;
    dateOfBirth?: string | null;
    date_of_birth?: string | null;
    birth_date?: string | null;
    dob?: string | null;
    birthday?: string | null;
    status?: string | null;
    isSuspended?: boolean;
  },
  now: Date = new Date()
): MonthlyBirthdayCachePayload | null {
  const existing = readMonthlyStaffBirthdaysCache(now);
  if (!existing) {
    // If the monthly cache hasn't been built yet, seed from cached unified directory if available
    const cachedDir = readCachedUnifiedDirectory();
    if (!cachedDir) {
      invalidateMonthlyStaffBirthdaysCache(now);
      return null;
    }
    const baseItems = computeCurrentMonthStaffBirthdays(cachedDir, now);
    writeMonthlyStaffBirthdaysCache(baseItems, now);
  }

  const current = readMonthlyStaffBirthdaysCache(now);
  if (!current) return null;

  const targetEmpId = String(employee.employeeId || employee.id || '').trim();
  const targetUserId = String(employee.userId || '').trim();
  const targetEmail = String(employee.email || '').trim().toLowerCase();

  const matchesItem = (item: MonthlyBirthdayStaffRecord): boolean => {
    if (targetEmpId && (item.id === targetEmpId || item.employeeId === targetEmpId)) return true;
    if (targetUserId && (item.userId === targetUserId || item.id === targetUserId)) return true;
    if (targetEmail && item.email && item.email.toLowerCase() === targetEmail) return true;
    return false;
  };

  const remaining = current.items.filter((item) => !matchesItem(item));
  const { month: currentMonth } = getEatDateParts(now);
  const resolvedDob = extractDobFromRecord(employee as any);
  const parsedDob = parseBirthMonthDay(resolvedDob);
  const eligible = isStaffEligibleForBirthdayList(employee.status, employee.isSuspended);

  if (eligible && parsedDob && isBirthDateInMonth(parsedDob, currentMonth, now) && !isPlaceholderFirmStaffRecord(employee)) {
    const existingItem = current.items.find(matchesItem);
    const fullName =
      String(employee.fullName || '').trim() ||
      `${String(employee.firstName || '').trim()} ${String(employee.lastName || '').trim()}`.trim() ||
      existingItem?.fullName ||
      targetEmail;
    if (!fullName) return writeMonthlyStaffBirthdaysCache(remaining, now);
    const nameParts = fullName.split(/\s+/).filter(Boolean);
    const firstName = String(employee.firstName || '').trim() || existingItem?.firstName || nameParts[0] || fullName;
    const lastName =
      String(employee.lastName || '').trim() || existingItem?.lastName || nameParts.slice(1).join(' ') || '';
    const primaryId = targetEmpId || existingItem?.id || targetUserId || targetEmail || `staff-${Date.now()}`;

    remaining.push({
      id: primaryId,
      employeeId: targetEmpId || existingItem?.employeeId || null,
      userId: targetUserId || existingItem?.userId || null,
      email: targetEmail || existingItem?.email || '',
      fullName,
      firstName,
      lastName,
      role: String(employee.role || '').trim() || existingItem?.role || 'Firm Staff',
      department: String(employee.department || '').trim() || existingItem?.department || '',
      dateOfBirth: parsedDob.iso,
      birthMonth: parsedDob.month,
      birthDay: parsedDob.day,
      isUuid: isValidPocketBaseId(primaryId),
    });
  }

  return writeMonthlyStaffBirthdaysCache(remaining, now);
}

/**
 * Automatic monthly staff birthday lookup backed by `mk_monthly_staff_birthdays_${YYYY}-${MM}`:
 * - Same month + cached: returns immediately from cache without querying PocketBase.
 * - New calendar month (e.g. 1st of month) or `forceRefresh`: fetches deduplicated staff once,
 *   computes current-month birthdays in EAT, persists to `localStorage`, and deduplicates concurrent callers.
 */
export async function getOrLoadMonthlyStaffBirthdays(options?: {
  forceRefresh?: boolean;
  fallbackUsers?: any[];
  now?: Date;
}): Promise<MonthlyBirthdayCachePayload> {
  const now = options?.now ?? new Date();
  const forceRefresh = Boolean(options?.forceRefresh);
  const { yearMonth } = getEatDateParts(now);

  if (!forceRefresh) {
    const cached = readMonthlyStaffBirthdaysCache(now);
    if (cached) {
      return cached;
    }
  }

  const inflightKey = `${yearMonth}:${forceRefresh ? 'force' : 'normal'}`;
  const existingPromise = inFlightMonthlyLookups.get(inflightKey);
  if (existingPromise) {
    return existingPromise;
  }

  const promise = (async () => {
    try {
      const unifiedStaff = await loadUnifiedDirectory({
        forceRefresh,
        reconcile: false,
        fallbackUsers: options?.fallbackUsers,
      });
      const currentMonthItems = computeCurrentMonthStaffBirthdays(unifiedStaff, now);
      return writeMonthlyStaffBirthdaysCache(currentMonthItems, now);
    } catch {
      const fallbackCached = readMonthlyStaffBirthdaysCache(now);
      if (fallbackCached) return fallbackCached;
      const snapshotDir = readCachedUnifiedDirectory();
      if (snapshotDir) {
        const items = computeCurrentMonthStaffBirthdays(snapshotDir, now);
        return writeMonthlyStaffBirthdaysCache(items, now);
      }
      return writeMonthlyStaffBirthdaysCache([], now);
    }
  })();

  inFlightMonthlyLookups.set(inflightKey, promise);
  try {
    return await promise;
  } finally {
    inFlightMonthlyLookups.delete(inflightKey);
  }
}
