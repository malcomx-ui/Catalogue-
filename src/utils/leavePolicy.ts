import {
  pb,
  isValidPocketBaseId,
  escapePbFilterValue,
  safePbGetFullList,
  invalidatePbCache,
  formatPocketBaseError,
} from '../lib/pocketbase';
import {
  calculateUgandaWorkingDays,
  type PublicHolidayConfig,
} from './ugandaHolidays';
import {
  extractBirthDateParts,
  formatCalendarIsoDate,
} from './dob';
import type { EmployeeAllowanceRecord } from '../lib/hrSupabase';

export const LEAVE_TYPES_UPDATED_EVENT = 'mk_leave_types_updated';
export const LEAVE_SNAPSHOTS_UPDATED_EVENT = 'mk_leave_snapshots_updated';

const LOCAL_LEAVE_TYPES_STORAGE_KEY = 'mk_hr_leave_types_v2';
const LOCAL_LEAVE_SNAPSHOTS_STORAGE_KEY = 'mk_hr_leave_year_snapshots_v2';

export interface LeaveTypePolicy {
  id: string;
  code: string;
  name: string;
  aliases?: string[];
  permittedDays: number;
  isPaid: boolean;
  allowCarryOver: boolean;
  maxCarryOverDays: number;
  resetOnDec31: boolean;
  enforceLimit: boolean;
  isActive: boolean;
  sortOrder: number;
  notes?: string;
  /** Alias of `notes` retained for UI backwards compatibility */
  description?: string;
  source?: 'pocketbase' | 'local' | 'default';
}

export interface LeaveYearSnapshotRecord {
  id?: string;
  employee_id: string;
  year: number;
  leave_type_code: string;
  leave_type_name: string;
  permitted_days: number;
  carried_over_days: number;
  days_taken: number;
  remaining_days: number;
  closed_on: string;
  status: 'closed' | 'active' | string;
  source?: 'pocketbase' | 'local';
}

export const DEFAULT_LEAVE_TYPES: LeaveTypePolicy[] = [
  {
    id: 'lt-annual',
    code: 'annual',
    name: 'Annual Leave',
    aliases: ['Annual', 'Annual Vacation'],
    permittedDays: 21,
    isPaid: true,
    allowCarryOver: false,
    maxCarryOverDays: 0,
    resetOnDec31: true,
    enforceLimit: false,
    isActive: true,
    sortOrder: 1,
    notes: 'Statutory paid annual leave (21 working days per calendar year, resets Dec 31).',
    description: 'Statutory paid annual leave (21 working days per calendar year, resets Dec 31).',
    source: 'default',
  },
  {
    id: 'lt-sick',
    code: 'sick',
    name: 'Sick Leave',
    aliases: ['Medical Leave', 'Sick'],
    permittedDays: 14,
    isPaid: true,
    allowCarryOver: false,
    maxCarryOverDays: 0,
    resetOnDec31: true,
    enforceLimit: false,
    isActive: true,
    sortOrder: 2,
    notes: 'Paid medical/sick leave with medical documentation for extended absences.',
    description: 'Paid medical/sick leave with medical documentation for extended absences.',
    source: 'default',
  },
  {
    id: 'lt-maternity-paternity',
    code: 'maternity_paternity',
    name: 'Maternity / Paternity',
    aliases: ['Maternity / Paternity Leave', 'Maternity Leave', 'Paternity Leave'],
    permittedDays: 60,
    isPaid: true,
    allowCarryOver: false,
    maxCarryOverDays: 0,
    resetOnDec31: true,
    enforceLimit: false,
    isActive: true,
    sortOrder: 3,
    notes: 'Statutory parental leave per Uganda Employment Act guidelines.',
    description: 'Statutory parental leave per Uganda Employment Act guidelines.',
    source: 'default',
  },
  {
    id: 'lt-compassionate',
    code: 'compassionate',
    name: 'Compassionate Leave',
    aliases: ['Bereavement Leave', 'Compassionate'],
    permittedDays: 7,
    isPaid: true,
    allowCarryOver: false,
    maxCarryOverDays: 0,
    resetOnDec31: true,
    enforceLimit: false,
    isActive: true,
    sortOrder: 4,
    notes: 'Paid compassionate or bereavement leave for immediate family emergencies.',
    description: 'Paid compassionate or bereavement leave for immediate family emergencies.',
    source: 'default',
  },
  {
    id: 'lt-study',
    code: 'study',
    name: 'Study Leave',
    aliases: ['Study / Bar Exam Leave', 'Bar Exam Leave', 'Exam Leave'],
    permittedDays: 10,
    isPaid: true,
    allowCarryOver: false,
    maxCarryOverDays: 0,
    resetOnDec31: true,
    enforceLimit: false,
    isActive: true,
    sortOrder: 5,
    notes: 'Leave for LDC Bar Course, professional examinations, or approved training.',
    description: 'Leave for LDC Bar Course, professional examinations, or approved training.',
    source: 'default',
  },
  {
    id: 'lt-unpaid',
    code: 'unpaid',
    name: 'Unpaid Leave',
    aliases: ['Leave Without Pay', 'LWOP'],
    permittedDays: 30,
    isPaid: false,
    allowCarryOver: false,
    maxCarryOverDays: 0,
    resetOnDec31: true,
    enforceLimit: false,
    isActive: true,
    sortOrder: 6,
    notes: 'Approved leave without pay subject to Managing Partner authorization.',
    description: 'Approved leave without pay subject to Managing Partner authorization.',
    source: 'default',
  },
];

let memoryLeaveTypesCache: LeaveTypePolicy[] | null = null;
let memorySnapshotsCache: LeaveYearSnapshotRecord[] | null = null;

function isMissingCollectionErr(err: any): boolean {
  const status = err?.status ?? err?.response?.code;
  const msg = String(err?.message || err?.response?.message || '').toLowerCase();
  return (
    status === 404 ||
    msg.includes('missing collection') ||
    msg.includes('collection context') ||
    msg.includes('not found')
  );
}

export function slugifyLeaveCode(name: string): string {
  const slug = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || `leave_${Date.now()}`;
}

function parseAliasesField(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item || '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item || '').trim()).filter(Boolean);
      }
    } catch {
      return raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function sortLeaveTypePolicies(list: LeaveTypePolicy[]): LeaveTypePolicy[] {
  return [...list].sort((a, b) => {
    const orderDiff = (a.sortOrder ?? 999) - (b.sortOrder ?? 999);
    if (orderDiff !== 0) return orderDiff;
    if (a.code === 'annual' && b.code !== 'annual') return -1;
    if (b.code === 'annual' && a.code !== 'annual') return 1;
    return a.name.localeCompare(b.name);
  });
}

function normalizeLeaveTypeRecord(
  row: any,
  source: 'pocketbase' | 'local' | 'default',
  fallbackSortOrder: number = 50
): LeaveTypePolicy {
  const name = String(row?.name || row?.leave_type || 'Leave').trim() || 'Leave';
  const code = String(row?.code || slugifyLeaveCode(name)).trim().toLowerCase();
  const defaultMatch = DEFAULT_LEAVE_TYPES.find((d) => d.code === code);

  const rawPermitted = Number(
    row?.permittedDays ??
      row?.permitted_days ??
      row?.max_days ??
      row?.annual_days ??
      row?.default_days ??
      defaultMatch?.permittedDays ??
      0
  );
  const permittedDays =
    Number.isFinite(rawPermitted) && rawPermitted >= 0 ? Math.round(rawPermitted) : 0;

  const allowCarryOver = Boolean(row?.allowCarryOver ?? row?.allow_carry_over ?? false);
  const rawMaxCarry = Number(
    row?.maxCarryOverDays ?? row?.max_carry_over_days ?? row?.carry_over_cap ?? 0
  );
  const maxCarryOverDays =
    allowCarryOver && Number.isFinite(rawMaxCarry) && rawMaxCarry > 0
      ? Math.round(rawMaxCarry)
      : 0;

  const rawReset =
    row?.resetOnDec31 ?? row?.resets_on_dec_31 ?? row?.reset_on_dec31;
  const resetOnDec31 = rawReset !== undefined ? Boolean(rawReset) : true;

  const rawSort = Number(row?.sortOrder ?? row?.sort_order);
  const sortOrder =
    Number.isFinite(rawSort) && rawSort >= 0
      ? Math.round(rawSort)
      : defaultMatch?.sortOrder ?? fallbackSortOrder;

  const notes = String(row?.notes ?? row?.description ?? '').trim();
  const parsedAliases = parseAliasesField(row?.aliases);
  const mergedAliases =
    parsedAliases.length > 0 ? parsedAliases : defaultMatch?.aliases || [];

  return {
    id: String(row?.id || `lt-${code}`),
    code,
    name,
    aliases: mergedAliases,
    permittedDays,
    isPaid:
      row?.isPaid !== undefined
        ? Boolean(row.isPaid)
        : row?.is_paid !== undefined
        ? Boolean(row.is_paid)
        : true,
    allowCarryOver,
    maxCarryOverDays,
    resetOnDec31,
    enforceLimit:
      row?.enforceLimit !== undefined
        ? Boolean(row.enforceLimit)
        : row?.enforce_limit !== undefined
        ? Boolean(row.enforce_limit)
        : false,
    isActive:
      row?.isActive !== undefined
        ? Boolean(row.isActive)
        : row?.is_active !== undefined
        ? Boolean(row.is_active)
        : true,
    sortOrder,
    notes,
    description: notes,
    source,
  };
}

function readLocalLeaveTypes(): LeaveTypePolicy[] | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw =
      window.localStorage.getItem(LOCAL_LEAVE_TYPES_STORAGE_KEY) ||
      window.localStorage.getItem('mk_hr_leave_types_v1');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    return sortLeaveTypePolicies(
      parsed.map((item, idx) =>
        normalizeLeaveTypeRecord(
          item,
          item?.source === 'pocketbase' ? 'pocketbase' : 'local',
          idx + 1
        )
      )
    );
  } catch {
    return null;
  }
}

function writeLocalLeaveTypes(policies: LeaveTypePolicy[]): void {
  const sorted = sortLeaveTypePolicies(policies);
  memoryLeaveTypesCache = sorted;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(LOCAL_LEAVE_TYPES_STORAGE_KEY, JSON.stringify(sorted));
  } catch {
    // ignore storage quota errors
  }
}

export function emitLeaveTypesUpdated(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(LEAVE_TYPES_UPDATED_EVENT));
}

export function emitLeaveSnapshotsUpdated(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(LEAVE_SNAPSHOTS_UPDATED_EVENT));
}

/**
 * Synchronously returns cached or default leave-type policies for instant dropdown rendering.
 */
export function readCachedLeaveTypes(): LeaveTypePolicy[] {
  if (memoryLeaveTypesCache && memoryLeaveTypesCache.length > 0) {
    return memoryLeaveTypesCache;
  }
  const local = readLocalLeaveTypes();
  if (local && local.length > 0) {
    memoryLeaveTypesCache = local;
    return local;
  }
  return DEFAULT_LEAVE_TYPES;
}

/**
 * Loads leave types from PocketBase (`leave_types`: name, code, permitted_days, is_paid,
 * resets_on_dec_31, allow_carry_over, max_carry_over_days, is_active, sort_order, notes)
 * with graceful fallback to localStorage and built-in defaults if the collection is not yet present.
 */
export async function loadLeaveTypes(options?: {
  forceRefresh?: boolean;
}): Promise<{ policies: LeaveTypePolicy[]; source: 'pocketbase' | 'local' | 'default' }> {
  const forceRefresh = Boolean(options?.forceRefresh);

  if (!forceRefresh && memoryLeaveTypesCache && memoryLeaveTypesCache.length > 0) {
    return {
      policies: memoryLeaveTypesCache,
      source: memoryLeaveTypesCache[0]?.source || 'default',
    };
  }

  try {
    const res = await safePbGetFullList<any>('leave_types', {
      pageSize: 100,
      cacheTtlMs: 60000,
      skipCache: forceRefresh,
    });

    if (!res.error && Array.isArray(res.data) && res.data.length > 0) {
      const localByCode = new Map(
        (readLocalLeaveTypes() || []).map((p) => [p.code.toLowerCase(), p])
      );
      const normalized = sortLeaveTypePolicies(
        res.data.map((row, idx) => {
          const item = normalizeLeaveTypeRecord(row, 'pocketbase', idx + 1);
          // Preserve local enforceLimit flag if PocketBase schema doesn't define enforce_limit
          if (row?.enforce_limit === undefined && row?.enforceLimit === undefined) {
            const localMatch = localByCode.get(item.code.toLowerCase());
            if (localMatch) {
              item.enforceLimit = localMatch.enforceLimit;
            }
          }
          return item;
        })
      );
      writeLocalLeaveTypes(normalized);
      return { policies: normalized, source: 'pocketbase' };
    }
  } catch {
    // Graceful fallback when `leave_types` collection is not yet provisioned
  }

  const local = readLocalLeaveTypes();
  if (local && local.length > 0) {
    memoryLeaveTypesCache = local;
    return { policies: local, source: 'local' };
  }

  memoryLeaveTypesCache = DEFAULT_LEAVE_TYPES;
  return { policies: DEFAULT_LEAVE_TYPES, source: 'default' };
}

export interface SaveLeaveTypeInput {
  id?: string;
  code?: string;
  name: string;
  aliases?: string[];
  permittedDays: number;
  isPaid: boolean;
  allowCarryOver: boolean;
  maxCarryOverDays: number;
  resetOnDec31: boolean;
  enforceLimit: boolean;
  isActive: boolean;
  sortOrder?: number;
  notes?: string;
  description?: string;
}

/**
 * Creates or updates a leave type policy in PocketBase (`leave_types`) using the exact
 * PocketBase schema fields (`name`, `code`, `permitted_days`, `is_paid`, `resets_on_dec_31`,
 * `allow_carry_over`, `max_carry_over_days`, `is_active`, `sort_order`, `notes`), with
 * seamless fallback to local storage if the collection has not been provisioned yet.
 */
export async function saveLeaveTypePolicy(input: SaveLeaveTypeInput): Promise<{
  success: boolean;
  policy: LeaveTypePolicy;
  persistedToPocketBase: boolean;
  notice: string | null;
}> {
  const cleanName = String(input.name || '').trim();
  const code = slugifyLeaveCode(input.code || cleanName);
  const permittedDays = Math.max(0, Math.round(Number(input.permittedDays) || 0));
  const allowCarryOver = Boolean(input.allowCarryOver);
  const maxCarryOverDays = allowCarryOver
    ? Math.max(0, Math.round(Number(input.maxCarryOverDays) || 0))
    : 0;
  const currentList = [...readCachedLeaveTypes()];
  const sortOrder =
    input.sortOrder !== undefined && Number.isFinite(Number(input.sortOrder))
      ? Math.max(0, Math.round(Number(input.sortOrder)))
      : currentList.length + 1;
  const cleanNotes = String(input.notes ?? input.description ?? '').trim();

  // Exact PocketBase `leave_types` schema payload
  const pbPayload: Record<string, any> = {
    name: cleanName,
    code,
    permitted_days: permittedDays,
    is_paid: Boolean(input.isPaid),
    resets_on_dec_31: Boolean(input.resetOnDec31),
    allow_carry_over: allowCarryOver,
    max_carry_over_days: maxCarryOverDays,
    is_active: Boolean(input.isActive),
    sort_order: sortOrder,
    notes: cleanNotes,
  };

  let persistedToPocketBase = false;
  let savedPolicy: LeaveTypePolicy | null = null;
  let notice: string | null = null;

  try {
    let targetPbId: string | null =
      input.id && isValidPocketBaseId(input.id) ? input.id : null;

    // If updating a default/local leave type that already exists in PB by `code`, update instead of duplicating
    if (!targetPbId) {
      const existingByCode = await pb
        .collection('leave_types')
        .getFirstListItem(`code="${escapePbFilterValue(code)}"`)
        .catch(() => null);
      if (existingByCode?.id && isValidPocketBaseId(String(existingByCode.id))) {
        targetPbId = String(existingByCode.id);
      }
    }

    if (targetPbId) {
      const updated = await pb.collection('leave_types').update(targetPbId, pbPayload);
      persistedToPocketBase = true;
      savedPolicy = normalizeLeaveTypeRecord(
        {
          ...updated,
          enforceLimit: Boolean(input.enforceLimit),
          aliases: Array.isArray(input.aliases) ? input.aliases : undefined,
        },
        'pocketbase',
        sortOrder
      );
    } else {
      const created = await pb.collection('leave_types').create(pbPayload);
      persistedToPocketBase = true;
      savedPolicy = normalizeLeaveTypeRecord(
        {
          ...created,
          enforceLimit: Boolean(input.enforceLimit),
          aliases: Array.isArray(input.aliases) ? input.aliases : undefined,
        },
        'pocketbase',
        sortOrder
      );
    }
    invalidatePbCache('pb:list:leave_types');
    invalidatePbCache('pb:page:leave_types');
  } catch (err: any) {
    if (isMissingCollectionErr(err)) {
      notice =
        'Saved locally (create the PocketBase `leave_types` collection to sync across devices).';
    } else {
      notice = `Saved locally (${formatPocketBaseError(err, 'PocketBase sync notice')}).`;
    }
  }

  const finalPolicy: LeaveTypePolicy =
    savedPolicy ||
    normalizeLeaveTypeRecord(
      {
        id: input.id || `lt-${code}-${Date.now()}`,
        ...pbPayload,
        enforceLimit: Boolean(input.enforceLimit),
        aliases: Array.isArray(input.aliases) ? input.aliases : [],
      },
      'local',
      sortOrder
    );

  const existingIdx = currentList.findIndex(
    (p) =>
      (input.id && p.id === input.id) ||
      p.id === finalPolicy.id ||
      p.code.toLowerCase() === finalPolicy.code.toLowerCase() ||
      p.name.toLowerCase() === finalPolicy.name.toLowerCase()
  );

  if (existingIdx >= 0) {
    currentList[existingIdx] = finalPolicy;
  } else {
    currentList.push(finalPolicy);
  }

  writeLocalLeaveTypes(currentList);
  emitLeaveTypesUpdated();

  return {
    success: true,
    policy: finalPolicy,
    persistedToPocketBase,
    notice,
  };
}

export async function deleteLeaveTypePolicy(policyId: string): Promise<{
  success: boolean;
  persistedToPocketBase: boolean;
}> {
  let persistedToPocketBase = false;
  if (isValidPocketBaseId(policyId)) {
    try {
      await pb.collection('leave_types').delete(policyId);
      persistedToPocketBase = true;
      invalidatePbCache('pb:list:leave_types');
      invalidatePbCache('pb:page:leave_types');
    } catch {
      // Fall back to removing from local cache
    }
  }

  const remaining = readCachedLeaveTypes().filter((p) => p.id !== policyId);
  writeLocalLeaveTypes(remaining.length > 0 ? remaining : DEFAULT_LEAVE_TYPES);
  emitLeaveTypesUpdated();

  return { success: true, persistedToPocketBase };
}

/**
 * Matches any leave request `leave_type` label (including legacy names like
 * "Study / Bar Exam Leave" or "Maternity / Paternity Leave") to a configured LeaveTypePolicy.
 */
export function matchLeaveTypePolicy(
  rawLeaveType: string | null | undefined,
  policies: LeaveTypePolicy[] = readCachedLeaveTypes()
): LeaveTypePolicy | null {
  const token = String(rawLeaveType || '').trim().toLowerCase();
  if (!token) {
    return policies.find((p) => p.code === 'annual') || policies[0] || null;
  }

  // 1. Exact name or code match
  const exact = policies.find(
    (p) => p.name.toLowerCase() === token || p.code.toLowerCase() === token
  );
  if (exact) return exact;

  // 2. Alias match
  const byAlias = policies.find((p) =>
    (p.aliases || []).some((alias) => alias.trim().toLowerCase() === token)
  );
  if (byAlias) return byAlias;

  // 3. Substring heuristic for legacy labels
  if (token.includes('annual')) return policies.find((p) => p.code === 'annual') || null;
  if (token.includes('sick') || token.includes('medical')) {
    return policies.find((p) => p.code === 'sick') || null;
  }
  if (token.includes('maternity') || token.includes('paternity')) {
    return (
      policies.find(
        (p) => p.code === 'maternity_paternity' || p.name.toLowerCase().includes('maternity')
      ) || null
    );
  }
  if (token.includes('compassionate') || token.includes('bereavement')) {
    return (
      policies.find(
        (p) => p.code === 'compassionate' || p.name.toLowerCase().includes('compassionate')
      ) || null
    );
  }
  if (token.includes('study') || token.includes('exam') || token.includes('bar')) {
    return (
      policies.find(
        (p) => p.code === 'study' || p.name.toLowerCase().includes('study')
      ) || null
    );
  }
  if (token.includes('unpaid') || token.includes('lwop')) {
    return policies.find((p) => p.code === 'unpaid' || !p.isPaid) || null;
  }

  return null;
}

export function isAnnualLeaveType(
  rawLeaveType?: string | null,
  policies: LeaveTypePolicy[] = readCachedLeaveTypes()
): boolean {
  const matched = matchLeaveTypePolicy(rawLeaveType, policies);
  if (matched) return matched.code === 'annual' || matched.name.toLowerCase().includes('annual');
  const norm = String(rawLeaveType || '').trim().toLowerCase();
  return !norm || norm.includes('annual');
}

// ============================================================================
// EAT Calendar-Year Date Splitting & Dec 31 Annual Reset Helpers
// ============================================================================

/**
 * Returns the current calendar year in `Africa/Kampala` (EAT), never host timezone.
 */
export function getCurrentEatYear(now: Date = new Date()): number {
  return extractBirthDateParts(now)?.year ?? new Date().getFullYear();
}

/**
 * Returns the current `YYYY-MM-DD` date string in `Africa/Kampala` (EAT) without `.toISOString()`.
 */
export function getCurrentEatIsoDate(now: Date = new Date()): string {
  const parts = extractBirthDateParts(now);
  return formatCalendarIsoDate(parts) || `${now.getFullYear()}-01-01`;
}

/**
 * Splits a leave date span (`startDate`..`endDate`, inclusive) across calendar year
 * boundaries (Dec 31 / Jan 1) and computes exact Uganda working days inside EACH calendar year.
 *
 * Example: `2025-12-29` to `2026-01-05` -> `{ 2025: 3, 2026: 2 }` (skipping Jan 1 New Year's Day & weekend).
 */
export function splitLeaveWorkingDaysByYear(
  startDate?: string | null,
  endDate?: string | null,
  configuredHolidays?: PublicHolidayConfig[]
): Record<number, number> {
  const start = extractBirthDateParts(startDate);
  const end = extractBirthDateParts(endDate);
  if (!start || !end) return {};

  const startIso = formatCalendarIsoDate(start);
  const endIso = formatCalendarIsoDate(end);
  if (!startIso || !endIso || endIso < startIso) return {};

  const byYear: Record<number, number> = {};

  if (start.year === end.year) {
    const days = calculateUgandaWorkingDays(startIso, endIso, configuredHolidays);
    if (days > 0) byYear[start.year] = days;
    return byYear;
  }

  // Clamp to each calendar year from start.year through end.year (max 3 years guard)
  const maxYear = Math.min(end.year, start.year + 2);
  for (let yr = start.year; yr <= maxYear; yr += 1) {
    const segStart = yr === start.year ? startIso : `${yr}-01-01`;
    const segEnd = yr === end.year ? endIso : `${yr}-12-31`;
    const days = calculateUgandaWorkingDays(segStart, segEnd, configuredHolidays);
    if (days > 0) {
      byYear[yr] = days;
    }
  }

  return byYear;
}

/**
 * Returns exact Uganda working days for a leave request that fall strictly within `targetYear`.
 * Cross-year leaves (e.g., Dec 28 -> Jan 4) only count the days occurring in `targetYear`.
 */
export function calculateWorkingDaysInYear(
  startDate?: string | null,
  endDate?: string | null,
  targetYear?: number,
  configuredHolidays?: PublicHolidayConfig[]
): number {
  if (!targetYear) {
    return calculateUgandaWorkingDays(startDate, endDate, configuredHolidays);
  }
  const split = splitLeaveWorkingDaysByYear(startDate, endDate, configuredHolidays);
  return split[targetYear] || 0;
}

/**
 * Returns true if a leave span overlaps calendar year `targetYear` (without UTC day-shift bugs).
 */
export function doesLeaveOverlapYear(
  startDate?: string | null,
  endDate?: string | null,
  targetYear?: number
): boolean {
  if (!targetYear) return true;
  const start = extractBirthDateParts(startDate);
  const end = extractBirthDateParts(endDate);
  if (!start && !end) return false;
  const sYear = start?.year ?? end!.year;
  const eYear = end?.year ?? start!.year;
  return targetYear >= sYear && targetYear <= eYear;
}

// ============================================================================
// PocketBase `leave_year_snapshots` Read / Write / Fallback Service
// ============================================================================

function normalizeSnapshotRecord(
  row: any,
  source: 'pocketbase' | 'local'
): LeaveYearSnapshotRecord | null {
  const employee_id = String(row?.employee_id || '').trim();
  const year = Number(row?.year);
  const leave_type_code = String(
    row?.leave_type_code || slugifyLeaveCode(row?.leave_type_name || '')
  )
    .trim()
    .toLowerCase();
  if (!employee_id || !Number.isFinite(year) || !leave_type_code) return null;

  const permitted_days = Math.max(0, Math.round(Number(row?.permitted_days) || 0));
  const carried_over_days = Math.max(0, Math.round(Number(row?.carried_over_days) || 0));
  const days_taken = Math.max(0, Math.round(Number(row?.days_taken) || 0));
  const remaining_days =
    row?.remaining_days !== undefined && Number.isFinite(Number(row.remaining_days))
      ? Math.max(0, Math.round(Number(row.remaining_days)))
      : Math.max(0, permitted_days + carried_over_days - days_taken);

  return {
    id: row?.id ? String(row.id) : undefined,
    employee_id,
    year: Math.round(year),
    leave_type_code,
    leave_type_name: String(row?.leave_type_name || leave_type_code).trim(),
    permitted_days,
    carried_over_days,
    days_taken,
    remaining_days,
    closed_on: String(row?.closed_on || `${Math.round(year)}-12-31`).trim(),
    status: String(row?.status || 'closed').trim().toLowerCase(),
    source,
  };
}

function readLocalLeaveSnapshots(): LeaveYearSnapshotRecord[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_LEAVE_SNAPSHOTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) =>
        normalizeSnapshotRecord(item, item?.source === 'pocketbase' ? 'pocketbase' : 'local')
      )
      .filter((r): r is LeaveYearSnapshotRecord => Boolean(r));
  } catch {
    return [];
  }
}

function writeLocalLeaveSnapshots(records: LeaveYearSnapshotRecord[]): void {
  memorySnapshotsCache = records;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(LOCAL_LEAVE_SNAPSHOTS_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // ignore storage quota errors
  }
}

function mergeSnapshotRecords(
  base: LeaveYearSnapshotRecord[],
  incoming: LeaveYearSnapshotRecord[]
): LeaveYearSnapshotRecord[] {
  const byKey = new Map<string, LeaveYearSnapshotRecord>();
  const makeKey = (r: LeaveYearSnapshotRecord) =>
    `${r.employee_id.trim().toLowerCase()}::${r.year}::${r.leave_type_code.trim().toLowerCase()}`;

  base.forEach((r) => byKey.set(makeKey(r), r));
  incoming.forEach((r) => byKey.set(makeKey(r), r));
  return Array.from(byKey.values());
}

export function readCachedLeaveYearSnapshots(): LeaveYearSnapshotRecord[] {
  if (memorySnapshotsCache) return memorySnapshotsCache;
  const local = readLocalLeaveSnapshots();
  memorySnapshotsCache = local;
  return local;
}

/**
 * Loads `leave_year_snapshots` from PocketBase (`employee_id`, `year`, `leave_type_code`,
 * `leave_type_name`, `permitted_days`, `carried_over_days`, `days_taken`, `remaining_days`,
 * `closed_on`, `status`) with graceful fallback to local storage if the collection is not present.
 */
export async function loadLeaveYearSnapshots(options?: {
  year?: number;
  employeeId?: string;
  forceRefresh?: boolean;
}): Promise<{ snapshots: LeaveYearSnapshotRecord[]; source: 'pocketbase' | 'local' | 'none' }> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const filterParts: string[] = [];

  if (options?.year && Number.isFinite(options.year)) {
    filterParts.push(`year=${Math.round(options.year)}`);
  }
  if (options?.employeeId && String(options.employeeId).trim()) {
    filterParts.push(
      `employee_id="${escapePbFilterValue(String(options.employeeId).trim())}"`
    );
  }
  const filterExpr = filterParts.length > 0 ? filterParts.join(' && ') : undefined;

  const filterLocalList = (list: LeaveYearSnapshotRecord[]): LeaveYearSnapshotRecord[] =>
    list.filter((r) => {
      if (options?.year && r.year !== Math.round(options.year)) return false;
      if (
        options?.employeeId &&
        r.employee_id.trim().toLowerCase() !== String(options.employeeId).trim().toLowerCase()
      ) {
        return false;
      }
      return true;
    });

  if (!forceRefresh && !filterExpr && memorySnapshotsCache && memorySnapshotsCache.length > 0) {
    return {
      snapshots: memorySnapshotsCache,
      source: memorySnapshotsCache.some((s) => s.source === 'pocketbase')
        ? 'pocketbase'
        : 'local',
    };
  }

  try {
    const res = await safePbGetFullList<any>('leave_year_snapshots', {
      ...(filterExpr ? { filter: filterExpr } : {}),
      pageSize: 200,
      cacheTtlMs: 60000,
      skipCache: forceRefresh,
    });

    if (!res.error && Array.isArray(res.data)) {
      const normalized = res.data
        .map((row) => normalizeSnapshotRecord(row, 'pocketbase'))
        .filter((r): r is LeaveYearSnapshotRecord => Boolean(r));

      if (!filterExpr) {
        writeLocalLeaveSnapshots(normalized);
      } else if (normalized.length > 0) {
        writeLocalLeaveSnapshots(mergeSnapshotRecords(readLocalLeaveSnapshots(), normalized));
      }

      if (normalized.length > 0) {
        return { snapshots: normalized, source: 'pocketbase' };
      }
      const localFallback = filterLocalList(readLocalLeaveSnapshots());
      return {
        snapshots: localFallback,
        source: localFallback.length > 0 ? 'local' : 'pocketbase',
      };
    }
  } catch {
    // Graceful fallback if `leave_year_snapshots` collection does not exist yet
  }

  const localFiltered = filterLocalList(readLocalLeaveSnapshots());
  return {
    snapshots: localFiltered,
    source: localFiltered.length > 0 ? 'local' : 'none',
  };
}

// ============================================================================
// Leaves Taken vs. Remaining Balance Report Engine & Historical Year Retrieval
// ============================================================================

export interface LeaveReportEmployeeInput {
  id: string;
  user_id?: string | null;
  full_name?: string;
  first_name?: string;
  last_name?: string;
  email?: string | null;
  department?: string | null;
  job_title?: string | null;
  status?: string | null;
}

export interface LeaveReportRequestInput {
  id: string;
  employee_id: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  status: string;
  workflow_stage?: string | null;
  employeeEmail?: string | null;
}

function classifyLeaveStatusBucket(lr: {
  id?: string | null;
  status?: string | null;
  workflow_stage?: string | null;
}): 'approved' | 'pending' | 'other' {
  let stageNorm = String(lr.workflow_stage || '').trim().toLowerCase();
  if (!stageNorm && lr.id && typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem('mk_leave_workflow_meta_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        const storedStage = parsed?.[String(lr.id).trim()]?.workflowStage;
        if (storedStage) stageNorm = String(storedStage).trim().toLowerCase();
      }
    } catch {
      // ignore storage errors
    }
  }
  if (stageNorm === 'approved') return 'approved';
  if (stageNorm === 'rejected') return 'other';
  if (
    stageNorm === 'pending_level1' ||
    stageNorm === 'level1_approved' ||
    stageNorm === 'awaiting_final_approval'
  ) {
    return 'pending';
  }
  const statusNorm = String(lr.status || '').trim().toLowerCase();
  if (statusNorm === 'approved' || statusNorm === 'active' || statusNorm === 'on leave') {
    return 'approved';
  }
  if (
    statusNorm === 'pending' ||
    statusNorm === 'level 1 approved' ||
    statusNorm === 'awaiting final approval'
  ) {
    return 'pending';
  }
  return 'other';
}

export interface EmployeeLeaveTypeBalanceRow {
  employeeId: string;
  employeeName: string;
  employeeEmail: string;
  department: string;
  jobTitle: string;
  year: number;
  leaveTypeId: string;
  leaveTypeCode: string;
  leaveTypeName: string;
  isPaid: boolean;
  resetOnDec31: boolean;
  allowCarryOver: boolean;
  permittedDays: number;
  carryOverDays: number;
  totalEntitlement: number;
  approvedDays: number;
  pendingDays: number;
  remainingDays: number;
  utilizationPercent: number;
  exceedsLimit: boolean;
  fromSnapshot?: boolean;
  snapshotStatus?: string | null;
  closedOn?: string | null;
}

export interface LeaveBalanceReportSummary {
  year: number;
  isHistoricalYear: boolean;
  resetDateLabel: string;
  hasArchivedSnapshots: boolean;
  archivedSnapshotCount: number;
  rows: EmployeeLeaveTypeBalanceRow[];
  totals: {
    totalEntitlement: number;
    totalApproved: number;
    totalPending: number;
    totalRemaining: number;
    overLimitCount: number;
    staffCount: number;
  };
}

function resolveEmployeeDisplayName(emp: LeaveReportEmployeeInput): string {
  const combined = `${String(emp.first_name || '').trim()} ${String(emp.last_name || '').trim()}`.trim();
  return String(emp.full_name || combined || emp.email || 'Staff Member').trim();
}

function findMatchingSnapshot(
  snapshots: LeaveYearSnapshotRecord[] | undefined,
  employeeKeys: string[],
  targetYear: number,
  leaveTypeCode: string
): LeaveYearSnapshotRecord | null {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return null;
  const keySet = new Set(employeeKeys.map((k) => k.trim().toLowerCase()).filter(Boolean));
  const codeLower = leaveTypeCode.trim().toLowerCase();

  let fallbackMatch: LeaveYearSnapshotRecord | null = null;
  for (const snap of snapshots) {
    if (snap.year !== targetYear) continue;
    if (snap.leave_type_code.trim().toLowerCase() !== codeLower) continue;
    if (!keySet.has(snap.employee_id.trim().toLowerCase())) continue;
    if (snap.status === 'closed') return snap;
    if (!fallbackMatch) fallbackMatch = snap;
  }
  return fallbackMatch;
}

function resolveAnnualAllowanceOverride(
  employeeIds: string[],
  targetYear: number,
  allowances: EmployeeAllowanceRecord[] | undefined,
  policy: LeaveTypePolicy,
  priorYearSnapshot?: LeaveYearSnapshotRecord | null
): { baseDays: number; carryOverDays: number } {
  let baseDays = policy.permittedDays;
  let carryOverDays = 0;
  let hasExplicitCarryOver = false;

  if (Array.isArray(allowances) && allowances.length > 0) {
    const keySet = new Set(employeeIds.map((k) => k.trim().toLowerCase()).filter(Boolean));
    let matchedRow: EmployeeAllowanceRecord | null = null;
    let matchedExactYear = false;

    for (const row of allowances) {
      if (!row?.employee_id) continue;
      const empKey = String(row.employee_id).trim().toLowerCase();
      if (!keySet.has(empKey)) continue;

      const rowYear =
        typeof row.year === 'number'
          ? row.year
          : typeof row.allowance_year === 'number'
          ? row.allowance_year
          : null;
      if (rowYear !== null && rowYear !== targetYear) continue;

      const isExact = rowYear === targetYear;
      if (!matchedRow || (isExact && !matchedExactYear)) {
        matchedRow = row;
        matchedExactYear = isExact;
      }
    }

    if (matchedRow) {
      const candidates = [
        matchedRow.annual_allowance,
        matchedRow.annual_leave_days,
        matchedRow.annual_days,
        matchedRow.allowance_days,
        matchedRow.total_days,
      ];
      const parsedBase = candidates.find(
        (v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
      );
      if (parsedBase !== undefined) {
        baseDays = Math.round(parsedBase);
      }

      if (policy.allowCarryOver) {
        const carryCandidates = [matchedRow.carry_over_days, matchedRow.carried_over_days];
        const parsedCarry = carryCandidates.find(
          (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
        );
        if (parsedCarry !== undefined) {
          hasExplicitCarryOver = true;
          carryOverDays =
            policy.maxCarryOverDays > 0
              ? Math.min(Math.round(parsedCarry), policy.maxCarryOverDays)
              : Math.round(parsedCarry);
        }
      }
    }
  }

  // If carry-over is enabled and no explicit allowance override exists, inherit from prior year's snapshot remaining days
  if (
    policy.allowCarryOver &&
    !hasExplicitCarryOver &&
    priorYearSnapshot &&
    priorYearSnapshot.remaining_days > 0
  ) {
    carryOverDays =
      policy.maxCarryOverDays > 0
        ? Math.min(Math.round(priorYearSnapshot.remaining_days), policy.maxCarryOverDays)
        : Math.round(priorYearSnapshot.remaining_days);
  }

  // If policy resets on Dec 31 with carry-over disabled, carryOverDays is strictly 0
  if (!policy.allowCarryOver) {
    carryOverDays = 0;
  }

  return { baseDays, carryOverDays };
}

/**
 * Builds the Leaves Taken vs. Remaining Balance report for a given calendar year
 * across all employees and configured leave types, honoring:
 * - Archived `leave_year_snapshots` records for past/closed years
 * - Dec 31 annual resets and optional carry-over from prior-year snapshots
 * - Cross-year working-day splitting in `Africa/Kampala` (EAT)
 */
export function buildLeaveBalanceReport(params: {
  year: number;
  employees: LeaveReportEmployeeInput[];
  leaveRequests: LeaveReportRequestInput[];
  leaveTypes?: LeaveTypePolicy[];
  employeeAllowances?: EmployeeAllowanceRecord[];
  snapshots?: LeaveYearSnapshotRecord[];
  configuredHolidays?: PublicHolidayConfig[];
  includeInactiveTypes?: boolean;
}): LeaveBalanceReportSummary {
  const currentYear = getCurrentEatYear();
  const targetYear = params.year || currentYear;
  const isHistoricalYear = targetYear < currentYear;
  const allPolicies =
    params.leaveTypes && params.leaveTypes.length > 0 ? params.leaveTypes : readCachedLeaveTypes();
  const activePolicies = params.includeInactiveTypes
    ? allPolicies
    : allPolicies.filter((p) => p.isActive);
  const snapshots = params.snapshots || [];

  // Build quick lookup from employee id / user_id / email -> canonical employeeId
  const empAliasToId = new Map<string, string>();
  const employeeList = [...(params.employees || [])];
  employeeList.forEach((emp) => {
    const canonical = String(emp.id);
    if (emp.id) empAliasToId.set(String(emp.id).trim().toLowerCase(), canonical);
    if (emp.user_id) empAliasToId.set(String(emp.user_id).trim().toLowerCase(), canonical);
    if (emp.email) empAliasToId.set(String(emp.email).trim().toLowerCase(), canonical);
  });

  // Aggregate approved and pending days per (canonicalEmployeeId, policy.code) strictly within targetYear
  const approvedByEmpType = new Map<string, number>();
  const pendingByEmpType = new Map<string, number>();

  (params.leaveRequests || []).forEach((lr) => {
    const daysInYear = calculateWorkingDaysInYear(
      lr.start_date,
      lr.end_date,
      targetYear,
      params.configuredHolidays
    );
    if (daysInYear <= 0) return;

    const bucket = classifyLeaveStatusBucket(lr);
    if (bucket === 'other') return;

    const empKeyRaw = String(lr.employee_id || '').trim().toLowerCase();
    const emailRaw = String(lr.employeeEmail || '').trim().toLowerCase();
    const canonicalEmpId =
      empAliasToId.get(empKeyRaw) ||
      (emailRaw ? empAliasToId.get(emailRaw) : undefined) ||
      String(lr.employee_id || '').trim();
    if (!canonicalEmpId) return;

    const matchedPolicy = matchLeaveTypePolicy(lr.leave_type, allPolicies);
    const typeCode = matchedPolicy?.code || slugifyLeaveCode(lr.leave_type);
    const compositeKey = `${canonicalEmpId.toLowerCase()}::${typeCode}`;

    if (bucket === 'approved') {
      approvedByEmpType.set(compositeKey, (approvedByEmpType.get(compositeKey) || 0) + daysInYear);
    } else if (bucket === 'pending') {
      pendingByEmpType.set(compositeKey, (pendingByEmpType.get(compositeKey) || 0) + daysInYear);
    }
  });

  const rows: EmployeeLeaveTypeBalanceRow[] = [];
  let totalEntitlement = 0;
  let totalApproved = 0;
  let totalPending = 0;
  let totalRemaining = 0;
  let overLimitCount = 0;
  let archivedSnapshotCount = 0;

  employeeList.forEach((emp) => {
    const empName = resolveEmployeeDisplayName(emp);
    const empEmail = String(emp.email || '').trim();
    const empDept = String(emp.department || 'Unassigned').trim();
    const empTitle = String(emp.job_title || 'Firm Staff').trim();
    const aliasIds = [emp.id, emp.user_id || '', empEmail].filter(Boolean);

    activePolicies.forEach((policy) => {
      const compositeKey = `${String(emp.id).toLowerCase()}::${policy.code}`;
      const liveApproved = approvedByEmpType.get(compositeKey) || 0;
      const livePending = pendingByEmpType.get(compositeKey) || 0;

      const yearSnap = findMatchingSnapshot(snapshots, aliasIds, targetYear, policy.code);
      const priorSnap = policy.allowCarryOver
        ? findMatchingSnapshot(snapshots, aliasIds, targetYear - 1, policy.code)
        : null;

      // Use archived `leave_year_snapshots` row for past/closed years (or when snapshot is explicitly closed)
      const useArchivedSnapshot = Boolean(
        yearSnap && (isHistoricalYear || yearSnap.status === 'closed')
      );

      let permittedDays: number;
      let carryOverDays: number;
      let approvedDays: number;
      let pendingDays: number;
      let remainingDays: number;

      if (useArchivedSnapshot && yearSnap) {
        archivedSnapshotCount += 1;
        permittedDays = yearSnap.permitted_days;
        carryOverDays = yearSnap.carried_over_days;
        approvedDays = yearSnap.days_taken;
        pendingDays = isHistoricalYear ? 0 : livePending;
        remainingDays = yearSnap.remaining_days;
      } else {
        const isAnnual = policy.code === 'annual';
        if (isAnnual) {
          const resolved = resolveAnnualAllowanceOverride(
            aliasIds,
            targetYear,
            params.employeeAllowances,
            policy,
            priorSnap
          );
          permittedDays = resolved.baseDays;
          carryOverDays = resolved.carryOverDays;
        } else {
          permittedDays = policy.permittedDays;
          carryOverDays =
            policy.allowCarryOver && priorSnap && priorSnap.remaining_days > 0
              ? policy.maxCarryOverDays > 0
                ? Math.min(priorSnap.remaining_days, policy.maxCarryOverDays)
                : priorSnap.remaining_days
              : 0;
        }
        approvedDays = liveApproved;
        pendingDays = livePending;
        remainingDays = Math.max(0, permittedDays + carryOverDays - approvedDays);
      }

      const totalEnt = permittedDays + carryOverDays;
      const exceedsLimit = totalEnt > 0 && approvedDays + pendingDays > totalEnt;
      const utilizationPercent =
        totalEnt > 0 ? Math.min(100, Math.round((approvedDays / totalEnt) * 100)) : 0;

      rows.push({
        employeeId: emp.id,
        employeeName: empName,
        employeeEmail: empEmail,
        department: empDept,
        jobTitle: empTitle,
        year: targetYear,
        leaveTypeId: policy.id,
        leaveTypeCode: policy.code,
        leaveTypeName: policy.name,
        isPaid: policy.isPaid,
        resetOnDec31: policy.resetOnDec31,
        allowCarryOver: policy.allowCarryOver,
        permittedDays,
        carryOverDays,
        totalEntitlement: totalEnt,
        approvedDays,
        pendingDays,
        remainingDays,
        utilizationPercent,
        exceedsLimit,
        fromSnapshot: useArchivedSnapshot,
        snapshotStatus: yearSnap?.status ?? null,
        closedOn: yearSnap?.closed_on ?? null,
      });

      totalEntitlement += totalEnt;
      totalApproved += approvedDays;
      totalPending += pendingDays;
      totalRemaining += remainingDays;
      if (exceedsLimit) overLimitCount += 1;
    });
  });

  const policyOrderMap = new Map(activePolicies.map((p, idx) => [p.code, p.sortOrder ?? idx]));
  rows.sort((a, b) => {
    const nameCmp = a.employeeName.localeCompare(b.employeeName);
    if (nameCmp !== 0) return nameCmp;
    const ordA = policyOrderMap.get(a.leaveTypeCode) ?? 999;
    const ordB = policyOrderMap.get(b.leaveTypeCode) ?? 999;
    if (ordA !== ordB) return ordA - ordB;
    return a.leaveTypeName.localeCompare(b.leaveTypeName);
  });

  return {
    year: targetYear,
    isHistoricalYear,
    resetDateLabel: `31 Dec ${targetYear}`,
    hasArchivedSnapshots: archivedSnapshotCount > 0,
    archivedSnapshotCount,
    rows,
    totals: {
      totalEntitlement,
      totalApproved,
      totalPending,
      totalRemaining,
      overLimitCount,
      staffCount: employeeList.length,
    },
  };
}

export interface LeaveBalanceCheckResult {
  hasWarning: boolean;
  isHardBlocked: boolean;
  policy: LeaveTypePolicy | null;
  requestedDaysTotal: number;
  yearBreakdowns: Array<{
    year: number;
    requestedDays: number;
    permittedDays: number;
    alreadyApproved: number;
    alreadyPending: number;
    remainingBeforeRequest: number;
    projectedRemaining: number;
    exceedsBy: number;
  }>;
  spansMultipleYears: boolean;
  message: string | null;
}

/**
 * Validates a proposed leave request against the employee's remaining balance for that
 * specific leave type in each calendar year touched by the request (handling Dec 31 splits).
 */
export function checkLeaveBalanceWarning(params: {
  employeeId?: string | null;
  employeeUserId?: string | null;
  employeeEmail?: string | null;
  leaveTypeName: string;
  startDate?: string | null;
  endDate?: string | null;
  leaveRequests: LeaveReportRequestInput[];
  leaveTypes?: LeaveTypePolicy[];
  employeeAllowances?: EmployeeAllowanceRecord[];
  snapshots?: LeaveYearSnapshotRecord[];
  configuredHolidays?: PublicHolidayConfig[];
}): LeaveBalanceCheckResult {
  const policies =
    params.leaveTypes && params.leaveTypes.length > 0 ? params.leaveTypes : readCachedLeaveTypes();
  const policy = matchLeaveTypePolicy(params.leaveTypeName, policies);
  const split = splitLeaveWorkingDaysByYear(
    params.startDate,
    params.endDate,
    params.configuredHolidays
  );
  const years = Object.keys(split)
    .map(Number)
    .filter((y) => Number.isFinite(y))
    .sort((a, b) => a - b);

  const requestedDaysTotal = years.reduce((sum, y) => sum + (split[y] || 0), 0);
  const spansMultipleYears = years.length > 1;

  if (!policy || requestedDaysTotal <= 0) {
    return {
      hasWarning: false,
      isHardBlocked: false,
      policy,
      requestedDaysTotal,
      yearBreakdowns: [],
      spansMultipleYears,
      message: null,
    };
  }

  const targetKeys = new Set(
    [params.employeeId, params.employeeUserId, params.employeeEmail]
      .filter(Boolean)
      .map((k) => String(k).trim().toLowerCase())
  );

  const yearBreakdowns = years.map((yr) => {
    const requestedDays = split[yr] || 0;
    const isAnnual = policy.code === 'annual';
    const priorSnap = policy.allowCarryOver
      ? findMatchingSnapshot(params.snapshots, Array.from(targetKeys), yr - 1, policy.code)
      : null;

    const resolvedAllowance = isAnnual
      ? resolveAnnualAllowanceOverride(
          Array.from(targetKeys),
          yr,
          params.employeeAllowances,
          policy,
          priorSnap
        )
      : {
          baseDays: policy.permittedDays,
          carryOverDays:
            policy.allowCarryOver && priorSnap && priorSnap.remaining_days > 0
              ? policy.maxCarryOverDays > 0
                ? Math.min(priorSnap.remaining_days, policy.maxCarryOverDays)
                : priorSnap.remaining_days
              : 0,
        };
    const permittedDays = resolvedAllowance.baseDays + resolvedAllowance.carryOverDays;

    let alreadyApproved = 0;
    let alreadyPending = 0;

    if (targetKeys.size > 0) {
      (params.leaveRequests || []).forEach((lr) => {
        const lrEmp = String(lr.employee_id || '').trim().toLowerCase();
        const lrEmail = String(lr.employeeEmail || '').trim().toLowerCase();
        if (!targetKeys.has(lrEmp) && !(lrEmail && targetKeys.has(lrEmail))) return;

        const lrPolicy = matchLeaveTypePolicy(lr.leave_type, policies);
        if (!lrPolicy || lrPolicy.code !== policy.code) return;

        const daysInYr = calculateWorkingDaysInYear(
          lr.start_date,
          lr.end_date,
          yr,
          params.configuredHolidays
        );
        if (daysInYr <= 0) return;

        const bucket = classifyLeaveStatusBucket(lr);
        if (bucket === 'approved') alreadyApproved += daysInYr;
        else if (bucket === 'pending') alreadyPending += daysInYr;
      });
    }

    const remainingBeforeRequest = Math.max(0, permittedDays - alreadyApproved);
    const availableAfterPending = Math.max(0, permittedDays - alreadyApproved - alreadyPending);
    const projectedRemaining = availableAfterPending - requestedDays;
    const exceedsBy =
      permittedDays > 0 && projectedRemaining < 0 ? Math.abs(projectedRemaining) : 0;

    return {
      year: yr,
      requestedDays,
      permittedDays,
      alreadyApproved,
      alreadyPending,
      remainingBeforeRequest,
      projectedRemaining,
      exceedsBy,
    };
  });

  const exceededYears = yearBreakdowns.filter((b) => b.exceedsBy > 0);
  const hasWarning = exceededYears.length > 0;
  const isHardBlocked = Boolean(hasWarning && policy.enforceLimit);

  let message: string | null = null;
  if (hasWarning) {
    const details = exceededYears
      .map(
        (b) =>
          `${b.year}: requesting ${b.requestedDays}d with ${Math.max(
            0,
            b.permittedDays - b.alreadyApproved - b.alreadyPending
          )}d available of ${b.permittedDays}d permitted (exceeds by ${b.exceedsBy}d)`
      )
      .join('; ');
    message = `${policy.name} limit exceeded — ${details}.`;
  }

  return {
    hasWarning,
    isHardBlocked,
    policy,
    requestedDaysTotal,
    yearBreakdowns,
    spansMultipleYears,
    message,
  };
}

/**
 * Returns a descending list of selectable calendar years for HR Leave Reports
 * (always includes the current EAT year plus at least 2 prior years, plus any years
 * found in leave requests or archived `leave_year_snapshots`).
 */
export function getAvailableLeaveReportYears(
  leaveRequests: Array<{ start_date?: string | null; end_date?: string | null }>,
  currentYear: number = getCurrentEatYear(),
  snapshots?: LeaveYearSnapshotRecord[]
): number[] {
  const yearSet = new Set<number>([currentYear, currentYear - 1, currentYear - 2]);
  (leaveRequests || []).forEach((lr) => {
    const s = extractBirthDateParts(lr.start_date)?.year;
    const e = extractBirthDateParts(lr.end_date)?.year;
    if (s && s >= 2020 && s <= currentYear + 1) yearSet.add(s);
    if (e && e >= 2020 && e <= currentYear + 1) yearSet.add(e);
  });
  (snapshots || []).forEach((snap) => {
    if (snap.year && snap.year >= 2020 && snap.year <= currentYear + 1) {
      yearSet.add(snap.year);
    }
  });
  return Array.from(yearSet).sort((a, b) => b - a);
}

/**
 * Persists per-employee, per-leave-type year-end snapshot rows to PocketBase
 * (`leave_year_snapshots`: `employee_id`, `year`, `leave_type_code`, `leave_type_name`,
 * `permitted_days`, `carried_over_days`, `days_taken`, `remaining_days`, `closed_on`, `status`)
 * and mirrors them in local storage so past-year reports and Dec 31 rollovers remain preserved.
 */
export async function archiveLeaveYearSnapshot(
  summary: LeaveBalanceReportSummary,
  options?: { closeYear?: boolean }
): Promise<{ persistedToPocketBase: boolean; savedCount: number; status: 'closed' | 'active' }> {
  const currentEatYear = getCurrentEatYear();
  const shouldClose = Boolean(options?.closeYear || summary.year < currentEatYear);
  const snapshotStatus: 'closed' | 'active' = shouldClose ? 'closed' : 'active';
  const closedOn = shouldClose ? `${summary.year}-12-31` : getCurrentEatIsoDate();

  const recordsToSave: LeaveYearSnapshotRecord[] = summary.rows.map((row) => ({
    employee_id: row.employeeId,
    year: summary.year,
    leave_type_code: row.leaveTypeCode,
    leave_type_name: row.leaveTypeName,
    permitted_days: row.permittedDays,
    carried_over_days: row.carryOverDays,
    days_taken: row.approvedDays,
    remaining_days: row.remainingDays,
    closed_on: closedOn,
    status: snapshotStatus,
    source: 'local',
  }));

  let persistedToPocketBase = false;
  const savedRecords: LeaveYearSnapshotRecord[] = [];

  try {
    // Load existing PocketBase snapshots for this year to upsert cleanly without duplicates
    const existingRes = await safePbGetFullList<any>('leave_year_snapshots', {
      filter: `year=${summary.year}`,
      pageSize: 500,
      skipCache: true,
    });

    if (existingRes.error && isMissingCollectionErr(existingRes.error)) {
      throw existingRes.error;
    }

    const existingByComposite = new Map<string, string>();
    (existingRes.data || []).forEach((item: any) => {
      const k = `${String(item?.employee_id || '').trim().toLowerCase()}::${String(
        item?.leave_type_code || ''
      )
        .trim()
        .toLowerCase()}`;
      if (item?.id) existingByComposite.set(k, String(item.id));
    });

    for (const rec of recordsToSave) {
      const payload = {
        employee_id: rec.employee_id,
        year: rec.year,
        leave_type_code: rec.leave_type_code,
        leave_type_name: rec.leave_type_name,
        permitted_days: rec.permitted_days,
        carried_over_days: rec.carried_over_days,
        days_taken: rec.days_taken,
        remaining_days: rec.remaining_days,
        closed_on: rec.closed_on,
        status: rec.status,
      };
      const composite = `${rec.employee_id.trim().toLowerCase()}::${rec.leave_type_code
        .trim()
        .toLowerCase()}`;
      const existingId = existingByComposite.get(composite);

      if (existingId && isValidPocketBaseId(existingId)) {
        const updated = await pb.collection('leave_year_snapshots').update(existingId, payload);
        savedRecords.push({
          ...rec,
          id: String(updated?.id || existingId),
          source: 'pocketbase',
        });
      } else {
        const created = await pb.collection('leave_year_snapshots').create(payload);
        savedRecords.push({
          ...rec,
          id: created?.id ? String(created.id) : undefined,
          source: 'pocketbase',
        });
      }
      persistedToPocketBase = true;
    }

    invalidatePbCache('pb:list:leave_year_snapshots');
    invalidatePbCache('pb:page:leave_year_snapshots');
  } catch {
    // Graceful fallback: persist snapshot rows locally if PocketBase collection is absent or blocked
    persistedToPocketBase = false;
  }

  const finalBatch = savedRecords.length > 0 ? savedRecords : recordsToSave;
  const merged = mergeSnapshotRecords(readLocalLeaveSnapshots(), finalBatch);
  writeLocalLeaveSnapshots(merged);
  emitLeaveSnapshotsUpdated();

  return {
    persistedToPocketBase,
    savedCount: finalBatch.length,
    status: snapshotStatus,
  };
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Exports filtered Leaves Taken vs. Remaining report rows to a downloadable CSV file.
 */
export function exportLeaveReportToCsv(
  rows: EmployeeLeaveTypeBalanceRow[],
  year: number,
  leaveTypeFilterLabel: string = 'All'
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const headers = [
    'Calendar Year',
    'Employee',
    'Email',
    'Department',
    'Role / Title',
    'Leave Type',
    'Paid / Unpaid',
    'Permitted Days',
    'Carry-Over Days',
    'Total Entitlement',
    'Approved Days Taken',
    'Pending Days',
    'Remaining Days',
    'Utilization (%)',
    'Data Source',
    'Annual Reset Rule',
  ];

  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) =>
      [
        r.year,
        r.employeeName,
        r.employeeEmail,
        r.department,
        r.jobTitle,
        r.leaveTypeName,
        r.isPaid ? 'Paid' : 'Unpaid',
        r.permittedDays,
        r.carryOverDays,
        r.totalEntitlement,
        r.approvedDays,
        r.pendingDays,
        r.remainingDays,
        `${r.utilizationPercent}%`,
        r.fromSnapshot ? `Archived Snapshot (${r.closedOn || `${r.year}-12-31`})` : 'Live Calculation',
        r.resetOnDec31
          ? r.allowCarryOver
            ? 'Resets 31 Dec (Carry-over allowed)'
            : 'Resets 31 Dec (No carry-over)'
          : 'No annual reset',
      ]
        .map(escapeCsvCell)
        .join(',')
    ),
  ];

  const csvContent = '\uFEFF' + lines.join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const safeFilter = slugifyLeaveCode(leaveTypeFilterLabel);
  const link = document.createElement('a');
  link.href = url;
  link.download = `mk_leave_balance_report_${year}_${safeFilter}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
