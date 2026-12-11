import {
  pb,
  isValidPocketBaseId,
  escapePbFilterValue,
  safePbGetFullList,
  invalidatePbCache,
  formatPocketBaseError,
} from '../lib/pocketbase';
import {
  calculateUgandaLeaveBreakdown,
  calculateUgandaWorkingDays,
  type PublicHolidayConfig,
} from './ugandaHolidays';
import {
  extractBirthDateParts,
  formatCalendarIsoDate,
} from './dob';

export const LEAVE_TYPES_UPDATED_EVENT = 'mk_leave_types_updated';
export const LEAVE_SNAPSHOTS_UPDATED_EVENT = 'mk_leave_snapshots_updated';
export const LEAVE_ADJUSTMENTS_UPDATED_EVENT = 'mk_leave_adjustments_updated';

const LEGACY_LEAVE_TYPES_STORAGE_KEYS = [
  'mk_hr_leave_types_v2',
  'mk_hr_leave_types_v1',
  'mk_leave_types_cache',
  'leave_types_cache',
];
const LOCAL_LEAVE_SNAPSHOTS_STORAGE_KEY = 'mk_hr_leave_year_snapshots_v2';
const LOCAL_INITIAL_ALLOCATIONS_STORAGE_KEY = 'mk_hr_initial_leave_allocations_v1';
const LOCAL_LEAVE_ADJUSTMENTS_STORAGE_KEY = 'mk_hr_leave_balance_adjustments_v1';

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

export interface StaffInitialLeaveAllocationRecord {
  id: string;
  employee_id: string;
  employee_email?: string | null;
  employee_name?: string | null;
  year: number;
  leave_type_code: string;
  leave_type_name: string;
  allocated_days: number;
  standard_days: number;
  created_at: string;
  created_by_name: string;
  created_by_email?: string | null;
  notes?: string | null;
  source?: 'pocketbase' | 'local';
}

export interface LeaveBalanceAdjustmentRecord {
  id: string;
  employee_id: string;
  employee_email?: string | null;
  employee_name: string;
  year: number;
  leave_type_code: string;
  leave_type_name: string;
  /** Positive to increase/refund days (e.g. +3 when called back early), negative to decrease/deduct days (e.g. -2) */
  delta_days: number;
  reason: string;
  adjusted_by_id?: string | null;
  adjusted_by_name: string;
  adjusted_by_email?: string | null;
  created_at: string;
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
    enforceLimit: true,
    isActive: true,
    sortOrder: 1,
    notes: 'Statutory paid annual leave (21 working days per calendar year, resets Dec 31 with 0 carry-forward).',
    description: 'Statutory paid annual leave (21 working days per calendar year, resets Dec 31 with 0 carry-forward).',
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
    enforceLimit: true,
    isActive: true,
    sortOrder: 2,
    notes: 'Paid medical/sick leave with medical documentation for extended absences.',
    description: 'Paid medical/sick leave with medical documentation for extended absences.',
    source: 'default',
  },
  {
    id: 'lt-maternity',
    code: 'maternity',
    name: 'Maternity Leave',
    aliases: ['Maternity', 'Maternity Leave'],
    permittedDays: 60,
    isPaid: true,
    allowCarryOver: false,
    maxCarryOverDays: 0,
    resetOnDec31: true,
    enforceLimit: true,
    isActive: true,
    sortOrder: 3,
    notes: 'Statutory paid maternity leave per Uganda Employment Act guidelines.',
    description: 'Statutory paid maternity leave per Uganda Employment Act guidelines.',
    source: 'default',
  },
  {
    id: 'lt-paternity',
    code: 'paternity',
    name: 'Paternity Leave',
    aliases: ['Paternity', 'Paternity Leave'],
    permittedDays: 6,
    isPaid: true,
    allowCarryOver: false,
    maxCarryOverDays: 0,
    resetOnDec31: true,
    enforceLimit: true,
    isActive: true,
    sortOrder: 4,
    notes: 'Statutory paid paternity leave (6 working days).',
    description: 'Statutory paid paternity leave (6 working days).',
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
    enforceLimit: true,
    isActive: true,
    sortOrder: 5,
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
    enforceLimit: true,
    isActive: true,
    sortOrder: 6,
    notes: 'Leave for LDC Bar Course, professional examinations, or approved training.',
    description: 'Leave for LDC Bar Course, professional examinations, or approved training.',
    source: 'default',
  },
];

let memoryLeaveTypesCache: LeaveTypePolicy[] | null = null;
let inflightLeaveTypesPromise: Promise<{
  policies: LeaveTypePolicy[];
  source: 'pocketbase' | 'local' | 'default';
}> | null = null;
let memorySnapshotsCache: LeaveYearSnapshotRecord[] | null = null;
let memoryInitialAllocationsCache: StaffInitialLeaveAllocationRecord[] | null = null;
let memoryLeaveAdjustmentsCache: LeaveBalanceAdjustmentRecord[] | null = null;

/**
 * Identifies legacy/removed Unpaid Leave records so they are stripped from all
 * desktop and mobile lists and never resurface from stale caches or PocketBase rows.
 */
export function isRemovedUnpaidLeaveType(row: {
  id?: string | null;
  code?: string | null;
  name?: string | null;
  isPaid?: boolean;
  is_paid?: boolean;
}): boolean {
  if (!row || typeof row !== 'object') return false;
  const idLower = String(row.id || '').trim().toLowerCase();
  const codeLower = String(row.code || '').trim().toLowerCase();
  const nameLower = String(row.name || '').trim().toLowerCase();
  return (
    idLower === 'lt-unpaid' ||
    codeLower === 'unpaid' ||
    codeLower === 'unpaid_leave' ||
    codeLower === 'lwop' ||
    nameLower === 'unpaid leave' ||
    nameLower === 'leave without pay' ||
    nameLower === 'lwop' ||
    nameLower.includes('unpaid leave')
  );
}

/**
 * Clears any stale browser-local leave-type caches (localStorage/sessionStorage)
 * and PocketBase list caches so desktop and mobile browsers always stay identical.
 */
export function clearStaleLeaveTypeCaches(): void {
  if (typeof window !== 'undefined') {
    for (const key of LEGACY_LEAVE_TYPES_STORAGE_KEYS) {
      try {
        window.localStorage?.removeItem(key);
      } catch {
        // ignore storage access errors
      }
      try {
        window.sessionStorage?.removeItem(key);
      } catch {
        // ignore storage access errors
      }
    }
  }
  invalidatePbCache('pb:list:leave_types');
  invalidatePbCache('pb:page:leave_types');
}

// Immediately purge any stale browser-local leave-type lists on module load
clearStaleLeaveTypeCaches();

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

  // Strict Year-End Reset policy: 0 carry-forward into the new year; all balances reset on Dec 31
  const allowCarryOver = false;
  const maxCarryOverDays = 0;
  const resetOnDec31 = true;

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
        : true,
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

function isLegacyCombinedParentalLeave(row: {
  id?: string | null;
  code?: string | null;
  name?: string | null;
}): boolean {
  const idLower = String(row?.id || '').trim().toLowerCase();
  const codeLower = String(row?.code || '').trim().toLowerCase();
  const nameLower = String(row?.name || '').trim().toLowerCase();
  return (
    idLower === 'lt-maternity-paternity' ||
    codeLower === 'maternity_paternity' ||
    (nameLower.includes('maternity') && nameLower.includes('paternity'))
  );
}

/**
 * Ensures any legacy combined "Maternity / Paternity" (`maternity_paternity`) record
 * is automatically split into separate "Maternity Leave" (`maternity`) and
 * "Paternity Leave" (`paternity`, 6 days default) records, and ensures both distinct
 * leave types exist with independent entitlements and no cross-aliasing.
 */
function ensureSeparateMaternityAndPaternityPolicies(
  list: LeaveTypePolicy[]
): LeaveTypePolicy[] {
  const defaultMaternity =
    DEFAULT_LEAVE_TYPES.find((d) => d.code === 'maternity') || DEFAULT_LEAVE_TYPES[2];
  const defaultPaternity =
    DEFAULT_LEAVE_TYPES.find((d) => d.code === 'paternity') || DEFAULT_LEAVE_TYPES[3];

  const expanded: LeaveTypePolicy[] = [];

  for (const item of list) {
    if (isLegacyCombinedParentalLeave(item)) {
      // Convert legacy combined record into Maternity Leave (keeping its PB id if valid so it updates cleanly)
      const matDays =
        Number.isFinite(item.permittedDays) && item.permittedDays > 0 && item.permittedDays !== 6
          ? item.permittedDays
          : defaultMaternity.permittedDays;
      expanded.push({
        ...defaultMaternity,
        id: isValidPocketBaseId(item.id) ? item.id : defaultMaternity.id,
        code: 'maternity',
        name: 'Maternity Leave',
        aliases: ['Maternity', 'Maternity Leave'],
        permittedDays: matDays,
        isPaid: item.isPaid,
        enforceLimit: item.enforceLimit,
        isActive: item.isActive,
        sortOrder: defaultMaternity.sortOrder,
        source: item.source,
      });
      continue;
    }

    // Sanitize aliases on any existing Maternity or Paternity record so they never cross-match
    if (item.code === 'maternity' || item.name.toLowerCase().includes('maternity')) {
      expanded.push({
        ...item,
        code: 'maternity',
        name: item.name.toLowerCase().includes('paternity') ? 'Maternity Leave' : item.name,
        aliases: (item.aliases || []).filter(
          (a) => !a.toLowerCase().includes('paternity')
        ),
      });
      continue;
    }

    if (item.code === 'paternity' || item.name.toLowerCase().includes('paternity')) {
      expanded.push({
        ...item,
        code: 'paternity',
        name: item.name.toLowerCase().includes('maternity') ? 'Paternity Leave' : item.name,
        aliases: (item.aliases || []).filter(
          (a) => !a.toLowerCase().includes('maternity')
        ),
      });
      continue;
    }

    expanded.push(item);
  }

  const hadLegacyCombined = list.some((p) => isLegacyCombinedParentalLeave(p));

  const hasMaternity = expanded.some(
    (p) => p.code === 'maternity' || p.name.toLowerCase().includes('maternity')
  );
  if (hadLegacyCombined && !hasMaternity) {
    expanded.push({ ...defaultMaternity });
  }

  const hasPaternity = expanded.some(
    (p) => p.code === 'paternity' || p.name.toLowerCase().includes('paternity')
  );
  if (hadLegacyCombined && !hasPaternity) {
    expanded.push({ ...defaultPaternity });
  }

  // Deduplicate by code and strip any removed Unpaid Leave entries
  const byCode = new Map<string, LeaveTypePolicy>();
  for (const policy of expanded) {
    if (isRemovedUnpaidLeaveType(policy)) continue;
    const key = policy.code.trim().toLowerCase();
    if (!byCode.has(key)) {
      byCode.set(key, policy);
    }
  }

  return sortLeaveTypePolicies(Array.from(byCode.values()));
}

/**
 * Normalizes and sanitizes any leave-type list through the single shared ruleset
 * (removing legacy Unpaid Leave and keeping Maternity/Paternity separated).
 */
export function sanitizeSharedLeaveTypes(list: LeaveTypePolicy[]): LeaveTypePolicy[] {
  if (!Array.isArray(list) || list.length === 0) return DEFAULT_LEAVE_TYPES;
  const cleaned = ensureSeparateMaternityAndPaternityPolicies(
    list.filter((item) => item && !isRemovedUnpaidLeaveType(item))
  );
  return cleaned.length > 0 ? cleaned : DEFAULT_LEAVE_TYPES;
}

function fingerprintLeaveTypes(list: LeaveTypePolicy[] | null): string {
  if (!Array.isArray(list)) return '';
  return list
    .map(
      (p) =>
        `${p.id}|${p.code}|${p.name}|${p.permittedDays}|${p.isPaid ? 1 : 0}|${
          p.isActive ? 1 : 0
        }|${p.sortOrder}`
    )
    .join(';;');
}

function setSharedMemoryLeaveTypes(
  policies: LeaveTypePolicy[],
  options?: { emitIfChanged?: boolean }
): LeaveTypePolicy[] {
  const sanitized = sanitizeSharedLeaveTypes(policies);
  const prevFingerprint = fingerprintLeaveTypes(memoryLeaveTypesCache);
  const nextFingerprint = fingerprintLeaveTypes(sanitized);
  memoryLeaveTypesCache = sanitized;
  // Always ensure no stale browser-local cache persists across desktop/mobile
  if (typeof window !== 'undefined') {
    for (const key of LEGACY_LEAVE_TYPES_STORAGE_KEYS) {
      try {
        window.localStorage?.removeItem(key);
      } catch {
        // ignore storage errors
      }
    }
  }
  if (options?.emitIfChanged && prevFingerprint && prevFingerprint !== nextFingerprint) {
    emitLeaveTypesUpdated();
  }
  return sanitized;
}

export function emitLeaveTypesUpdated(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(LEAVE_TYPES_UPDATED_EVENT));
}

export function emitLeaveSnapshotsUpdated(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(LEAVE_SNAPSHOTS_UPDATED_EVENT));
}

export function emitLeaveAdjustmentsUpdated(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(LEAVE_ADJUSTMENTS_UPDATED_EVENT));
  window.dispatchEvent(new CustomEvent(LEAVE_TYPES_UPDATED_EVENT));
  window.dispatchEvent(new CustomEvent(LEAVE_SNAPSHOTS_UPDATED_EVENT));
}

/**
 * Synchronously returns the single shared leave-type list (from live PocketBase
 * memory state or built-in defaults—never stale browser-local localStorage copies).
 */
export function readCachedLeaveTypes(): LeaveTypePolicy[] {
  if (memoryLeaveTypesCache !== null) {
    return sanitizeSharedLeaveTypes(memoryLeaveTypesCache);
  }
  return DEFAULT_LEAVE_TYPES;
}

/**
 * Loads leave types directly from the single shared PocketBase (`leave_types`) source
 * so desktop and mobile browsers stay identical with zero stale localStorage divergence.
 */
export async function loadLeaveTypes(options?: {
  forceRefresh?: boolean;
}): Promise<{ policies: LeaveTypePolicy[]; source: 'pocketbase' | 'local' | 'default' }> {
  const forceRefresh = Boolean(options?.forceRefresh);

  if (!forceRefresh && memoryLeaveTypesCache !== null) {
    return {
      policies: sanitizeSharedLeaveTypes(memoryLeaveTypesCache),
      source: memoryLeaveTypesCache[0]?.source || 'pocketbase',
    };
  }

  if (!forceRefresh && inflightLeaveTypesPromise) {
    return inflightLeaveTypesPromise;
  }

  const runFetch = async (): Promise<{
    policies: LeaveTypePolicy[];
    source: 'pocketbase' | 'local' | 'default';
  }> => {
    clearStaleLeaveTypeCaches();

    try {
      const res = await safePbGetFullList<any>('leave_types', {
        pageSize: 100,
        cacheTtlMs: 0,
        skipCache: true,
      });

      if (!res.error && Array.isArray(res.data) && res.data.length > 0) {
        const authRec = pb.authStore.record as Record<string, any> | null;
        const canMutateLeaveTypes = Boolean(
          pb.authStore.isValid &&
            authRec &&
            (authRec.is_super_admin === true ||
              String(authRec.email || '').trim().toLowerCase() === 'infosightug@gmail.com' ||
              ['super_admin', 'superadmin', 'system_admin', 'partner', 'managing_partner'].includes(
                String(authRec.role || '').trim().toLowerCase()
              ))
        );

        // Purge any legacy Unpaid Leave rows from PocketBase in the background so all devices stay clean
        const removedUnpaidRows = res.data.filter((row) => isRemovedUnpaidLeaveType(row));
        if (canMutateLeaveTypes && removedUnpaidRows.length > 0) {
          removedUnpaidRows.forEach((row) => {
            if (row?.id && isValidPocketBaseId(String(row.id))) {
              void pb
                .collection('leave_types')
                .delete(String(row.id), { requestKey: null })
                .catch(() => null);
            }
          });
          invalidatePbCache('pb:list:leave_types');
          invalidatePbCache('pb:page:leave_types');
        }

        const activeRawRows = res.data.filter((row) => !isRemovedUnpaidLeaveType(row));
        const rawNormalized = activeRawRows.map((row, idx) =>
          normalizeLeaveTypeRecord(row, 'pocketbase', idx + 1)
        );

        const hadLegacyCombinedInPb = activeRawRows.some((row) =>
          isLegacyCombinedParentalLeave(row)
        );
        const hadPaternityInPb = rawNormalized.some(
          (p) => p.code === 'paternity' || p.name.toLowerCase().includes('paternity')
        );
        const separated = sanitizeSharedLeaveTypes(rawNormalized);

        // Sync separated Maternity Leave and Paternity Leave (6 days) to PocketBase in the background if PB still had legacy combined record
        if (canMutateLeaveTypes && hadLegacyCombinedInPb) {
          const matPolicy = separated.find((p) => p.code === 'maternity');
          const patPolicy = separated.find((p) => p.code === 'paternity');
          if (matPolicy && isValidPocketBaseId(matPolicy.id)) {
            void pb
              .collection('leave_types')
              .update(
                matPolicy.id,
                {
                  name: matPolicy.name,
                  code: 'maternity',
                  permitted_days: matPolicy.permittedDays,
                  is_paid: matPolicy.isPaid,
                  resets_on_dec_31: true,
                  allow_carry_over: false,
                  max_carry_over_days: 0,
                  is_active: matPolicy.isActive,
                  sort_order: matPolicy.sortOrder,
                  notes: matPolicy.notes || '',
                },
                { requestKey: null }
              )
              .catch(() => null);
          }
          if (!hadPaternityInPb && patPolicy) {
            void pb
              .collection('leave_types')
              .create(
                {
                  name: patPolicy.name,
                  code: 'paternity',
                  permitted_days: patPolicy.permittedDays,
                  is_paid: patPolicy.isPaid,
                  resets_on_dec_31: true,
                  allow_carry_over: false,
                  max_carry_over_days: 0,
                  is_active: patPolicy.isActive,
                  sort_order: patPolicy.sortOrder,
                  notes: patPolicy.notes || '',
                },
                { requestKey: null }
              )
              .then((created) => {
                if (created?.id) {
                  patPolicy.id = String(created.id);
                  patPolicy.source = 'pocketbase';
                  setSharedMemoryLeaveTypes(separated, { emitIfChanged: true });
                }
              })
              .catch(() => null);
          }
        }

        const synced = setSharedMemoryLeaveTypes(separated, { emitIfChanged: true });
        return { policies: synced, source: 'pocketbase' };
      }
    } catch {
      // Graceful fallback when `leave_types` collection is not yet provisioned
    }

    const fallback = setSharedMemoryLeaveTypes(DEFAULT_LEAVE_TYPES, { emitIfChanged: true });
    return { policies: fallback, source: 'default' };
  };

  const promise = runFetch().finally(() => {
    if (inflightLeaveTypesPromise === promise) {
      inflightLeaveTypesPromise = null;
    }
  });
  inflightLeaveTypesPromise = promise;
  return promise;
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
  // Strict Year-End Reset policy: 0 carry-forward into the new year
  const allowCarryOver = false;
  const maxCarryOverDays = 0;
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
    resets_on_dec_31: true,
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
        .getFirstListItem(`code="${escapePbFilterValue(code)}"`, { requestKey: null })
        .catch(() => null);
      if (existingByCode?.id && isValidPocketBaseId(String(existingByCode.id))) {
        targetPbId = String(existingByCode.id);
      }
    }

    if (targetPbId) {
      const updated = await pb
        .collection('leave_types')
        .update(targetPbId, pbPayload, { requestKey: null });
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
      const created = await pb
        .collection('leave_types')
        .create(pbPayload, { requestKey: null });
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

  setSharedMemoryLeaveTypes(currentList);
  emitLeaveTypesUpdated();

  return {
    success: true,
    policy: finalPolicy,
    persistedToPocketBase,
    notice,
  };
}

export async function deleteLeaveTypePolicy(
  policyId: string,
  policyCode?: string
): Promise<{
  success: boolean;
  persistedToPocketBase: boolean;
}> {
  let persistedToPocketBase = false;
  let targetPbId: string | null = isValidPocketBaseId(policyId) ? policyId : null;

  if (!targetPbId && policyCode) {
    try {
      const existingByCode = await pb
        .collection('leave_types')
        .getFirstListItem(
          `code="${escapePbFilterValue(policyCode.trim().toLowerCase())}"`,
          { requestKey: null }
        )
        .catch(() => null);
      if (existingByCode?.id && isValidPocketBaseId(String(existingByCode.id))) {
        targetPbId = String(existingByCode.id);
      }
    } catch {
      // ignore lookup error
    }
  }

  if (targetPbId) {
    try {
      await pb.collection('leave_types').delete(targetPbId, { requestKey: null });
      persistedToPocketBase = true;
      invalidatePbCache('pb:list:leave_types');
      invalidatePbCache('pb:page:leave_types');
    } catch {
      // Fall back to removing from local cache
    }
  }

  const normalizedCode = policyCode ? policyCode.trim().toLowerCase() : '';
  const remaining = readCachedLeaveTypes().filter(
    (p) => p.id !== policyId && (!normalizedCode || p.code.toLowerCase() !== normalizedCode)
  );
  setSharedMemoryLeaveTypes(remaining);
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

  // 3. Substring heuristic for legacy labels (Paternity and Maternity strictly separated)
  if (token.includes('annual')) return policies.find((p) => p.code === 'annual') || null;
  if (token.includes('sick') || token.includes('medical')) {
    return policies.find((p) => p.code === 'sick') || null;
  }
  if (token.includes('paternity') && !token.includes('maternity')) {
    return (
      policies.find(
        (p) => p.code === 'paternity' || p.name.toLowerCase().includes('paternity')
      ) || null
    );
  }
  if (token.includes('maternity')) {
    return (
      policies.find(
        (p) => p.code === 'maternity' || p.name.toLowerCase().includes('maternity')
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

export interface LeaveDateRestrictionCheck {
  valid: boolean;
  todayIso: string;
  currentYearMonth: string;
  hasPastMonth: boolean;
  hasBackdate: boolean;
  hasInvalidOrder: boolean;
  error: string | null;
}

/**
 * Validates leave request `startDate` and `endDate` against strict date & month rules:
 * 1. No Past Months: Rejects any date whose year/month (`YYYY-MM`) is earlier than the current year/month.
 * 2. No Backdates: Rejects any date earlier than today (`YYYY-MM-DD`), allowing only today and future dates.
 * 3. Chronological Order: Rejects `endDate < startDate`.
 */
export function validateLeaveDatesCurrentForward(
  startDate?: string | null,
  endDate?: string | null,
  referenceTodayIso?: string
): LeaveDateRestrictionCheck {
  const todayIso = (referenceTodayIso || getCurrentEatIsoDate()).slice(0, 10);
  const currentYearMonth = todayIso.slice(0, 7);

  const sParts = startDate ? extractBirthDateParts(startDate) : null;
  const eParts = endDate ? extractBirthDateParts(endDate) : null;
  const sIso = sParts ? formatCalendarIsoDate(sParts) : '';
  const eIso = eParts ? formatCalendarIsoDate(eParts) : '';

  const sYearMonth = sIso ? sIso.slice(0, 7) : '';
  const eYearMonth = eIso ? eIso.slice(0, 7) : '';

  const startInPastMonth = Boolean(sYearMonth && sYearMonth < currentYearMonth);
  const endInPastMonth = Boolean(eYearMonth && eYearMonth < currentYearMonth);
  const hasPastMonth = startInPastMonth || endInPastMonth;

  const startIsBackdated = Boolean(sIso && sIso < todayIso);
  const endIsBackdated = Boolean(eIso && eIso < todayIso);
  const hasBackdate = startIsBackdated || endIsBackdated;

  const hasInvalidOrder = Boolean(sIso && eIso && eIso < sIso);

  if (hasPastMonth) {
    return {
      valid: false,
      todayIso,
      currentYearMonth,
      hasPastMonth: true,
      hasBackdate: true,
      hasInvalidOrder,
      error: `Dates in past months are not permitted. Please select a date from the current month (${todayIso}) onwards.`,
    };
  }

  if (hasBackdate) {
    return {
      valid: false,
      todayIso,
      currentYearMonth,
      hasPastMonth: false,
      hasBackdate: true,
      hasInvalidOrder,
      error: `Backdated leave dates are not permitted. Please select today (${todayIso}) or a future date.`,
    };
  }

  if (hasInvalidOrder) {
    return {
      valid: false,
      todayIso,
      currentYearMonth,
      hasPastMonth: false,
      hasBackdate: false,
      hasInvalidOrder: true,
      error: 'End date must be on or after the start date.',
    };
  }

  return {
    valid: true,
    todayIso,
    currentYearMonth,
    hasPastMonth: false,
    hasBackdate: false,
    hasInvalidOrder: false,
    error: null,
  };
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
// Mid-Year Onboarding Initial Leave Allocations (Per-Employee, Per-Year)
// ============================================================================

function normalizeInitialAllocationRecord(
  row: any,
  source: 'pocketbase' | 'local' = 'local'
): StaffInitialLeaveAllocationRecord | null {
  const employee_id = String(row?.employee_id || '').trim();
  const year = Number(row?.year);
  const leave_type_code = String(
    row?.leave_type_code || slugifyLeaveCode(row?.leave_type_name || '')
  )
    .trim()
    .toLowerCase();
  if (!employee_id || !Number.isFinite(year) || !leave_type_code) return null;

  const allocated_days = Math.max(0, Math.round(Number(row?.allocated_days) || 0));
  const standard_days = Math.max(0, Math.round(Number(row?.standard_days ?? allocated_days) || 0));

  return {
    id: String(row?.id || `init-alloc-${employee_id}-${year}-${leave_type_code}`),
    employee_id,
    employee_email: row?.employee_email ? String(row.employee_email).trim() : null,
    employee_name: row?.employee_name ? String(row.employee_name).trim() : null,
    year: Math.round(year),
    leave_type_code,
    leave_type_name: String(row?.leave_type_name || leave_type_code).trim(),
    allocated_days,
    standard_days,
    created_at: String(row?.created_at || row?.created || new Date().toISOString()),
    created_by_name: String(row?.created_by_name || 'Super Admin / HR').trim(),
    created_by_email: row?.created_by_email ? String(row.created_by_email).trim() : null,
    notes: row?.notes ? String(row.notes).trim() : null,
    source,
  };
}

function readLocalInitialAllocations(): StaffInitialLeaveAllocationRecord[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_INITIAL_ALLOCATIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) =>
        normalizeInitialAllocationRecord(
          item,
          item?.source === 'pocketbase' ? 'pocketbase' : 'local'
        )
      )
      .filter((r): r is StaffInitialLeaveAllocationRecord => Boolean(r));
  } catch {
    return [];
  }
}

function writeLocalInitialAllocations(records: StaffInitialLeaveAllocationRecord[]): void {
  memoryInitialAllocationsCache = records;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(LOCAL_INITIAL_ALLOCATIONS_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // ignore quota errors
  }
}

export function readCachedInitialLeaveAllocations(): StaffInitialLeaveAllocationRecord[] {
  if (memoryInitialAllocationsCache !== null) return memoryInitialAllocationsCache;
  const local = readLocalInitialAllocations();
  memoryInitialAllocationsCache = local;
  return local;
}

export async function loadInitialLeaveAllocations(options?: {
  year?: number;
  employeeId?: string;
  forceRefresh?: boolean;
}): Promise<StaffInitialLeaveAllocationRecord[]> {
  const forceRefresh = Boolean(options?.forceRefresh);
  try {
    const res = await safePbGetFullList<any>('leave_initial_allocations', {
      pageSize: 250,
      cacheTtlMs: 30000,
      skipCache: forceRefresh,
    });
    if (!res.error && Array.isArray(res.data) && res.data.length > 0) {
      const pbRecords = res.data
        .map((r) => normalizeInitialAllocationRecord(r, 'pocketbase'))
        .filter((r): r is StaffInitialLeaveAllocationRecord => Boolean(r));
      const localRecords = readLocalInitialAllocations();
      const byComposite = new Map<string, StaffInitialLeaveAllocationRecord>();
      const makeKey = (rec: StaffInitialLeaveAllocationRecord) =>
        `${rec.employee_id.trim().toLowerCase()}::${rec.year}::${rec.leave_type_code.trim().toLowerCase()}`;
      localRecords.forEach((r) => byComposite.set(makeKey(r), r));
      pbRecords.forEach((r) => byComposite.set(makeKey(r), r));
      writeLocalInitialAllocations(Array.from(byComposite.values()));
    }
  } catch {
    // Graceful local fallback when collection is not present
  }

  const all = readCachedInitialLeaveAllocations();
  return all.filter((r) => {
    if (options?.year && r.year !== Math.round(options.year)) return false;
    if (
      options?.employeeId &&
      r.employee_id.trim().toLowerCase() !== String(options.employeeId).trim().toLowerCase()
    ) {
      return false;
    }
    return true;
  });
}

export function findMatchingInitialAllocation(
  allocations: StaffInitialLeaveAllocationRecord[] | undefined,
  employeeKeys: string[],
  targetYear: number,
  leaveTypeCode: string
): StaffInitialLeaveAllocationRecord | null {
  const list = allocations !== undefined ? allocations : readCachedInitialLeaveAllocations();
  if (!Array.isArray(list) || list.length === 0) return null;
  const keySet = new Set(
    employeeKeys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
  );
  if (keySet.size === 0) return null;
  const codeLower = leaveTypeCode.trim().toLowerCase();

  for (const rec of list) {
    if (rec.year !== targetYear) continue;
    if (rec.leave_type_code.trim().toLowerCase() !== codeLower) continue;
    const recEmpId = rec.employee_id.trim().toLowerCase();
    const recEmail = String(rec.employee_email || '').trim().toLowerCase();
    if (keySet.has(recEmpId) || (recEmail && keySet.has(recEmail))) {
      return rec;
    }
  }
  return null;
}

/**
 * Saves individual initial leave day allocations for an employee when onboarding/adding
 * or editing staff within the calendar year.
 * Scoped strictly to `year` (defaulting to current EAT year) so that at year-end reset
 * on Jan 1 of the next year, balances automatically reset to standard entitled days with 0 carry-forward.
 */
export async function saveStaffInitialLeaveAllocations(params: {
  employeeId: string;
  employeeEmail?: string | null;
  employeeName?: string | null;
  year?: number;
  allocations: Array<{
    leaveTypeCode: string;
    leaveTypeName: string;
    allocatedDays: number;
    standardDays: number;
  }>;
  actorName?: string;
  actorEmail?: string | null;
  notes?: string | null;
}): Promise<StaffInitialLeaveAllocationRecord[]> {
  const empId = String(params.employeeId || params.employeeEmail || '').trim();
  const empEmail = params.employeeEmail ? String(params.employeeEmail).trim().toLowerCase() : null;
  const empName = params.employeeName ? String(params.employeeName).trim() : null;
  const targetYear = Math.round(Number(params.year) || getCurrentEatYear());
  const nowIso = new Date().toISOString();
  const actorName = String(params.actorName || 'Super Admin / HR').trim();
  const actorEmail = params.actorEmail ? String(params.actorEmail).trim() : null;

  if (!empId) return [];

  const existing = [...readCachedInitialLeaveAllocations()];
  const matchKeys = new Set([empId.toLowerCase(), empEmail || ''].filter(Boolean));

  const incomingCodes = new Set(
    params.allocations.map((a) => a.leaveTypeCode.trim().toLowerCase())
  );
  const kept = existing.filter((rec) => {
    if (rec.year !== targetYear) return true;
    const recCode = rec.leave_type_code.trim().toLowerCase();
    if (!incomingCodes.has(recCode)) return true;
    const isSameEmp =
      matchKeys.has(rec.employee_id.trim().toLowerCase()) ||
      (rec.employee_email && matchKeys.has(rec.employee_email.trim().toLowerCase()));
    return !isSameEmp;
  });

  const savedBatch: StaffInitialLeaveAllocationRecord[] = [];

  for (const item of params.allocations) {
    const code = item.leaveTypeCode.trim().toLowerCase();
    const allocatedDays = Math.max(0, Math.round(Number(item.allocatedDays) || 0));
    const standardDays = Math.max(0, Math.round(Number(item.standardDays) || 0));

    const record: StaffInitialLeaveAllocationRecord = {
      id: `init-alloc-${empId}-${targetYear}-${code}-${Date.now()}`,
      employee_id: empId,
      employee_email: empEmail,
      employee_name: empName,
      year: targetYear,
      leave_type_code: code,
      leave_type_name: item.leaveTypeName.trim() || code,
      allocated_days: allocatedDays,
      standard_days: standardDays,
      created_at: nowIso,
      created_by_name: actorName,
      created_by_email: actorEmail,
      notes: params.notes || 'Mid-year onboarding initial leave allocation',
      source: 'local',
    };

    try {
      const created = await pb.collection('leave_initial_allocations').create(
        {
          employee_id: record.employee_id,
          employee_email: record.employee_email || '',
          employee_name: record.employee_name || '',
          year: record.year,
          leave_type_code: record.leave_type_code,
          leave_type_name: record.leave_type_name,
          allocated_days: record.allocated_days,
          standard_days: record.standard_days,
          created_by_name: record.created_by_name,
          created_by_email: record.created_by_email || '',
          notes: record.notes || '',
        },
        { requestKey: null }
      );
      if (created?.id) {
        record.id = String(created.id);
        record.source = 'pocketbase';
      }
      invalidatePbCache('pb:list:leave_initial_allocations');
    } catch {
      // Graceful local storage fallback when collection is not present
    }

    savedBatch.push(record);
  }

  const updatedAll = [...kept, ...savedBatch];
  writeLocalInitialAllocations(updatedAll);
  emitLeaveAdjustmentsUpdated();
  return savedBatch;
}

// ============================================================================
// Super Admin Leave Balance Adjustments (with Mandatory Reason & Audit Log)
// ============================================================================

function normalizeAdjustmentRecord(
  row: any,
  source: 'pocketbase' | 'local' = 'local'
): LeaveBalanceAdjustmentRecord | null {
  const employee_id = String(row?.employee_id || '').trim();
  const year = Number(row?.year);
  const leave_type_code = String(
    row?.leave_type_code || slugifyLeaveCode(row?.leave_type_name || '')
  )
    .trim()
    .toLowerCase();
  const delta_days = Math.round(Number(row?.delta_days) || 0);
  const reason = String(row?.reason || '').trim();

  if (!employee_id || !Number.isFinite(year) || !leave_type_code || delta_days === 0 || !reason) {
    return null;
  }

  return {
    id: String(row?.id || `adj-${employee_id}-${year}-${Date.now()}`),
    employee_id,
    employee_email: row?.employee_email ? String(row.employee_email).trim() : null,
    employee_name: String(row?.employee_name || row?.employee_email || 'Staff Member').trim(),
    year: Math.round(year),
    leave_type_code,
    leave_type_name: String(row?.leave_type_name || leave_type_code).trim(),
    delta_days,
    reason,
    adjusted_by_id: row?.adjusted_by_id ? String(row.adjusted_by_id).trim() : null,
    adjusted_by_name: String(row?.adjusted_by_name || 'Super Admin').trim(),
    adjusted_by_email: row?.adjusted_by_email ? String(row.adjusted_by_email).trim() : null,
    created_at: String(row?.created_at || row?.created || new Date().toISOString()),
    source,
  };
}

function readLocalLeaveAdjustments(): LeaveBalanceAdjustmentRecord[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_LEAVE_ADJUSTMENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) =>
        normalizeAdjustmentRecord(item, item?.source === 'pocketbase' ? 'pocketbase' : 'local')
      )
      .filter((r): r is LeaveBalanceAdjustmentRecord => Boolean(r))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  } catch {
    return [];
  }
}

function writeLocalLeaveAdjustments(records: LeaveBalanceAdjustmentRecord[]): void {
  const sorted = [...records].sort((a, b) => b.created_at.localeCompare(a.created_at));
  memoryLeaveAdjustmentsCache = sorted;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(LOCAL_LEAVE_ADJUSTMENTS_STORAGE_KEY, JSON.stringify(sorted));
  } catch {
    // ignore quota errors
  }
}

export function readCachedLeaveBalanceAdjustments(): LeaveBalanceAdjustmentRecord[] {
  if (memoryLeaveAdjustmentsCache !== null) return memoryLeaveAdjustmentsCache;
  const local = readLocalLeaveAdjustments();
  memoryLeaveAdjustmentsCache = local;
  return local;
}

export async function loadLeaveBalanceAdjustments(options?: {
  year?: number;
  employeeId?: string;
  forceRefresh?: boolean;
}): Promise<LeaveBalanceAdjustmentRecord[]> {
  const forceRefresh = Boolean(options?.forceRefresh);
  try {
    const res = await safePbGetFullList<any>('leave_balance_adjustments', {
      pageSize: 250,
      cacheTtlMs: 30000,
      skipCache: forceRefresh,
    });
    if (!res.error && Array.isArray(res.data) && res.data.length > 0) {
      const pbRecords = res.data
        .map((r) => normalizeAdjustmentRecord(r, 'pocketbase'))
        .filter((r): r is LeaveBalanceAdjustmentRecord => Boolean(r));
      const localRecords = readLocalLeaveAdjustments();
      const byId = new Map<string, LeaveBalanceAdjustmentRecord>();
      localRecords.forEach((r) => byId.set(r.id, r));
      pbRecords.forEach((r) => byId.set(r.id, r));
      const merged = Array.from(byId.values()).sort((a, b) =>
        b.created_at.localeCompare(a.created_at)
      );
      writeLocalLeaveAdjustments(merged);
    }
  } catch {
    // Graceful local fallback
  }

  const all = readCachedLeaveBalanceAdjustments();
  return all.filter((r) => {
    if (options?.year && r.year !== Math.round(options.year)) return false;
    if (
      options?.employeeId &&
      r.employee_id.trim().toLowerCase() !== String(options.employeeId).trim().toLowerCase()
    ) {
      return false;
    }
    return true;
  });
}

export function getMatchingLeaveAdjustments(
  adjustments: LeaveBalanceAdjustmentRecord[] | undefined,
  employeeKeys: string[],
  targetYear: number,
  leaveTypeCode?: string
): LeaveBalanceAdjustmentRecord[] {
  const list = adjustments !== undefined ? adjustments : readCachedLeaveBalanceAdjustments();
  if (!Array.isArray(list) || list.length === 0) return [];
  const keySet = new Set(
    employeeKeys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
  );
  if (keySet.size === 0) return [];
  const codeLower = leaveTypeCode ? leaveTypeCode.trim().toLowerCase() : null;

  return list.filter((rec) => {
    if (rec.year !== targetYear) return false;
    if (codeLower && rec.leave_type_code.trim().toLowerCase() !== codeLower) return false;
    const recEmpId = rec.employee_id.trim().toLowerCase();
    const recEmail = String(rec.employee_email || '').trim().toLowerCase();
    return keySet.has(recEmpId) || (recEmail !== '' && keySet.has(recEmail));
  });
}

/**
 * Records a Super Admin manual leave balance adjustment (increase/refund or decrease/deduction).
 * Strictly enforces a mandatory non-empty reason and logs who made the adjustment, date/time,
 * leave type, day delta, and reason for audit history.
 */
export async function recordSuperAdminLeaveAdjustment(input: {
  employeeId: string;
  employeeEmail?: string | null;
  employeeName: string;
  year?: number;
  leaveTypeCode: string;
  leaveTypeName: string;
  deltaDays: number;
  reason: string;
  adjustedById?: string | null;
  adjustedByName: string;
  adjustedByEmail?: string | null;
}): Promise<{
  success: boolean;
  record?: LeaveBalanceAdjustmentRecord;
  error?: string;
  persistedToPocketBase: boolean;
}> {
  const cleanReason = String(input.reason || '').trim();
  if (!cleanReason) {
    return {
      success: false,
      error: 'A mandatory reason is required for every leave balance adjustment.',
      persistedToPocketBase: false,
    };
  }

  const deltaDays = Math.round(Number(input.deltaDays) || 0);
  if (deltaDays === 0) {
    return {
      success: false,
      error: 'Adjustment days must be a non-zero number (positive to increase/refund, negative to deduct).',
      persistedToPocketBase: false,
    };
  }

  const empId = String(input.employeeId || input.employeeEmail || '').trim();
  if (!empId) {
    return {
      success: false,
      error: 'Please select a valid staff member.',
      persistedToPocketBase: false,
    };
  }

  const targetYear = Math.round(Number(input.year) || getCurrentEatYear());
  const code = slugifyLeaveCode(input.leaveTypeCode || input.leaveTypeName);
  const nowIso = new Date().toISOString();

  const record: LeaveBalanceAdjustmentRecord = {
    id: `adj-${empId}-${targetYear}-${code}-${Date.now()}`,
    employee_id: empId,
    employee_email: input.employeeEmail ? String(input.employeeEmail).trim().toLowerCase() : null,
    employee_name: String(input.employeeName || input.employeeEmail || 'Staff Member').trim(),
    year: targetYear,
    leave_type_code: code,
    leave_type_name: String(input.leaveTypeName || code).trim(),
    delta_days: deltaDays,
    reason: cleanReason,
    adjusted_by_id: input.adjustedById ? String(input.adjustedById).trim() : null,
    adjusted_by_name: String(input.adjustedByName || 'Super Admin').trim(),
    adjusted_by_email: input.adjustedByEmail ? String(input.adjustedByEmail).trim() : null,
    created_at: nowIso,
    source: 'local',
  };

  let persistedToPocketBase = false;
  try {
    const created = await pb.collection('leave_balance_adjustments').create(
      {
        employee_id: record.employee_id,
        employee_email: record.employee_email || '',
        employee_name: record.employee_name,
        year: record.year,
        leave_type_code: record.leave_type_code,
        leave_type_name: record.leave_type_name,
        delta_days: record.delta_days,
        reason: record.reason,
        adjusted_by_id: record.adjusted_by_id || '',
        adjusted_by_name: record.adjusted_by_name,
        adjusted_by_email: record.adjusted_by_email || '',
        created_at: record.created_at,
      },
      { requestKey: null }
    );
    if (created?.id) {
      record.id = String(created.id);
      record.source = 'pocketbase';
      persistedToPocketBase = true;
    }
    invalidatePbCache('pb:list:leave_balance_adjustments');
  } catch {
    // Graceful local storage fallback
  }

  const currentList = readCachedLeaveBalanceAdjustments();
  writeLocalLeaveAdjustments([record, ...currentList]);
  emitLeaveAdjustmentsUpdated();

  return {
    success: true,
    record,
    persistedToPocketBase,
  };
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
  const carried_over_days = 0;
  const days_taken = Math.max(0, Math.round(Number(row?.days_taken) || 0));
  const remaining_days =
    row?.remaining_days !== undefined && Number.isFinite(Number(row.remaining_days))
      ? Math.max(0, Math.round(Number(row.remaining_days)))
      : Math.max(0, permitted_days - days_taken);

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
  const rowStageNorm = String(lr.workflow_stage || '').trim().toLowerCase();
  const statusNorm = String(lr.status || '').trim().toLowerCase();

  let storedStageNorm = '';
  if (lr.id && typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem('mk_leave_workflow_meta_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        const storedStage = parsed?.[String(lr.id).trim()]?.workflowStage;
        if (storedStage) storedStageNorm = String(storedStage).trim().toLowerCase();
      }
    } catch {
      // ignore storage errors
    }
  }

  // 1. Canceled / Withdrawn / Declined / Rejected NEVER count toward approved or pending balances
  if (
    rowStageNorm === 'cancelled' ||
    rowStageNorm === 'canceled' ||
    rowStageNorm === 'withdrawn' ||
    rowStageNorm === 'rejected' ||
    rowStageNorm === 'declined' ||
    statusNorm === 'cancelled' ||
    statusNorm === 'canceled' ||
    statusNorm === 'withdrawn' ||
    statusNorm === 'rejected' ||
    statusNorm === 'declined' ||
    statusNorm === 'denied' ||
    storedStageNorm === 'cancelled' ||
    storedStageNorm === 'canceled' ||
    storedStageNorm === 'withdrawn'
  ) {
    return 'other';
  }

  // 2. Explicit terminal Approved status from PocketBase takes precedence over stale local pending cache
  if (
    rowStageNorm === 'approved' ||
    rowStageNorm === 'final_approved' ||
    ((statusNorm === 'approved' ||
      statusNorm === 'final approved' ||
      statusNorm === 'final_approved' ||
      statusNorm === 'active' ||
      statusNorm === 'on leave') &&
      rowStageNorm !== 'level1_approved' &&
      rowStageNorm !== 'awaiting_final_approval' &&
      rowStageNorm !== 'forwarded')
  ) {
    return 'approved';
  }

  // 3. Explicit multi-stage workflow states
  const effectiveStage = rowStageNorm || storedStageNorm;
  if (effectiveStage === 'approved' || effectiveStage === 'final_approved') return 'approved';
  if (effectiveStage === 'rejected' || effectiveStage === 'declined') return 'other';
  if (
    effectiveStage === 'pending_level1' ||
    effectiveStage === 'level1_approved' ||
    effectiveStage === 'awaiting_final_approval' ||
    effectiveStage === 'forwarded'
  ) {
    return 'pending';
  }

  if (
    statusNorm === 'pending' ||
    statusNorm === 'pending approval' ||
    statusNorm === 'level 1 approved' ||
    statusNorm === 'awaiting final approval' ||
    statusNorm === 'level1_approved' ||
    statusNorm === 'awaiting_final_approval' ||
    statusNorm === 'forwarded'
  ) {
    return 'pending';
  }
  return 'other';
}

function resolvePolicyLeaveDates(lr: any): { startDate: string; endDate: string } {
  if (!lr || typeof lr !== 'object') return { startDate: '', endDate: '' };
  const normDate = (raw: any): string => {
    const parts = extractBirthDateParts(raw);
    const iso = formatCalendarIsoDate(parts);
    if (iso) return iso;
    const fallback = String(raw || '').trim().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(fallback) ? fallback : '';
  };
  const startDate = normDate(
    lr.start_date || lr.startDate || lr.from_date || lr.fromDate || lr.leave_start_date || lr.date_from
  );
  const rawEnd = normDate(
    lr.end_date || lr.endDate || lr.to_date || lr.toDate || lr.leave_end_date || lr.date_to
  );
  const rawReturn = normDate(
    lr.return_date || lr.returnDate || lr.resumption_date || lr.resumptionDate
  );
  let endDate = rawEnd || rawReturn || startDate;
  if (startDate && endDate && endDate < startDate) {
    endDate = startDate;
  }
  return { startDate, endDate };
}

function deduplicateLeaveReportInputs(
  list: LeaveReportRequestInput[] | undefined
): LeaveReportRequestInput[] {
  if (!Array.isArray(list) || list.length === 0) return [];
  const byId = new Map<string, LeaveReportRequestInput>();
  const noId: LeaveReportRequestInput[] = [];
  const rankBucket = (item: LeaveReportRequestInput): number => {
    const b = classifyLeaveStatusBucket(item);
    if (b === 'approved') return 3;
    if (b === 'other') return 2;
    return 1;
  };
  const freshnessMs = (item: any): number => {
    const cands = [
      item?.final_decided_at,
      item?.forwarded_at,
      item?.cancelled_at,
      item?.level1_decided_at,
      item?.updated_at,
      item?.updated,
      item?.created_at,
      item?.created,
    ];
    let best = 0;
    for (const c of cands) {
      if (!c) continue;
      const ms = Date.parse(String(c));
      if (Number.isFinite(ms) && ms > best) best = ms;
    }
    return best;
  };
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim();
    if (!id) {
      noId.push(item);
      continue;
    }
    const prev = byId.get(id);
    if (!prev) {
      byId.set(id, item);
      continue;
    }
    const prevRank = rankBucket(prev);
    const nextRank = rankBucket(item);
    if (nextRank > prevRank || (nextRank === prevRank && freshnessMs(item) >= freshnessMs(prev))) {
      byId.set(id, { ...prev, ...item });
    }
  }
  return [...Array.from(byId.values()), ...noId];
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
  standardPermittedDays: number;
  permittedDays: number;
  hasInitialAllocation: boolean;
  adjustedDays: number;
  adjustmentCount: number;
  adjustments: LeaveBalanceAdjustmentRecord[];
  carryOverDays: number;
  totalEntitlement: number;
  approvedDays: number;
  pendingDays: number;
  remainingDays: number;
  projectedRemainingDays: number;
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

/**
 * Resolves the starting entitlement for a calendar year.
 * When a year ends and a new year begins, 0 unused leave days are carried forward (`carryOverDays = 0`),
 * and balances reset to the standard entitled days set by the Super Admin (or the staff member's
 * configured mid-year initial allocation for their onboarding year).
 */
export function resolvePolicyEntitlement(
  policy: LeaveTypePolicy,
  _priorYearSnapshot?: LeaveYearSnapshotRecord | null,
  initialAllocation?: StaffInitialLeaveAllocationRecord | null
): { baseDays: number; carryOverDays: number; hasInitialAllocation: boolean } {
  const hasInitialAllocation = Boolean(initialAllocation);
  const baseDays = initialAllocation
    ? Math.max(0, Math.round(initialAllocation.allocated_days))
    : policy.permittedDays;
  // Year-End Reset policy: 0 carry-forward when a new year begins
  const carryOverDays = 0;

  return { baseDays, carryOverDays, hasInitialAllocation };
}

/**
 * Builds the Leaves Taken vs. Remaining Balance report for a given calendar year
 * across all employees and configured leave types, honoring:
 * - Archived `leave_year_snapshots` records for past/closed years
 * - Dec 31 annual resets with 0 carry-forward
 * - Mid-year onboarding initial leave day allocations for the onboarding year
 * - Super Admin manual leave balance adjustments (with mandatory reason and audit history)
 * - Cross-year working-day splitting in `Africa/Kampala` (EAT)
 */
export function buildLeaveBalanceReport(params: {
  year: number;
  employees: LeaveReportEmployeeInput[];
  leaveRequests: LeaveReportRequestInput[];
  leaveTypes?: LeaveTypePolicy[];
  snapshots?: LeaveYearSnapshotRecord[];
  initialAllocations?: StaffInitialLeaveAllocationRecord[];
  adjustments?: LeaveBalanceAdjustmentRecord[];
  configuredHolidays?: PublicHolidayConfig[];
  includeInactiveTypes?: boolean;
}): LeaveBalanceReportSummary {
  const currentYear = getCurrentEatYear();
  const targetYear = params.year || currentYear;
  const isHistoricalYear = targetYear < currentYear;
  const allPolicies =
    params.leaveTypes !== undefined ? params.leaveTypes : readCachedLeaveTypes();
  const activePolicies = params.includeInactiveTypes
    ? allPolicies
    : allPolicies.filter((p) => p.isActive);
  const snapshots = params.snapshots || [];
  const initialAllocations =
    params.initialAllocations !== undefined
      ? params.initialAllocations
      : readCachedInitialLeaveAllocations();
  const adjustments =
    params.adjustments !== undefined
      ? params.adjustments
      : readCachedLeaveBalanceAdjustments();

  // Build quick lookup from employee id / user_id / email -> canonical employeeId
  const empAliasToId = new Map<string, string>();
  const employeeList = [...(params.employees || [])];
  employeeList.forEach((emp) => {
    const canonical = String(emp.id);
    if (emp.id) empAliasToId.set(String(emp.id).trim().toLowerCase(), canonical);
    if ((emp as any).employee_id) {
      empAliasToId.set(String((emp as any).employee_id).trim().toLowerCase(), canonical);
    }
    if (emp.user_id) empAliasToId.set(String(emp.user_id).trim().toLowerCase(), canonical);
    if ((emp as any).linked_profile_id) {
      empAliasToId.set(String((emp as any).linked_profile_id).trim().toLowerCase(), canonical);
    }
    if (emp.email) empAliasToId.set(String(emp.email).trim().toLowerCase(), canonical);
  });

  // Aggregate approved and pending days per (canonicalEmployeeId, policy.code) strictly within targetYear
  const approvedByEmpType = new Map<string, number>();
  const pendingByEmpType = new Map<string, number>();

  deduplicateLeaveReportInputs(params.leaveRequests).forEach((lr) => {
    const { startDate: lrStart, endDate: lrEnd } = resolvePolicyLeaveDates(lr);
    const daysInYear = calculateWorkingDaysInYear(
      lrStart,
      lrEnd,
      targetYear,
      params.configuredHolidays
    );
    if (daysInYear <= 0) return;

    const bucket = classifyLeaveStatusBucket(lr);
    if (bucket === 'other') return;

    const rawLr = lr as any;
    const candidateKeys = [
      lr.employee_id,
      rawLr.requester_employee_id,
      rawLr.requester_user_id,
      rawLr.user_id,
      lr.employeeEmail,
      rawLr.employee_email,
      rawLr.requester_email,
    ]
      .map((k) => String(k || '').trim().toLowerCase())
      .filter(Boolean);
    let canonicalEmpId = '';
    for (const key of candidateKeys) {
      const resolved = empAliasToId.get(key);
      if (resolved) {
        canonicalEmpId = resolved;
        break;
      }
    }
    if (!canonicalEmpId) {
      canonicalEmpId = String(lr.employee_id || '').trim();
    }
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
      const initialAlloc = findMatchingInitialAllocation(
        initialAllocations,
        aliasIds,
        targetYear,
        policy.code
      );
      const matchingAdjustments = getMatchingLeaveAdjustments(
        adjustments,
        aliasIds,
        targetYear,
        policy.code
      );
      const adjustedDays = matchingAdjustments.reduce((sum, a) => sum + a.delta_days, 0);

      // Use archived `leave_year_snapshots` row for past/closed years (or when snapshot is explicitly closed)
      const useArchivedSnapshot = Boolean(
        yearSnap && (isHistoricalYear || yearSnap.status === 'closed')
      );

      let permittedDays: number;
      let carryOverDays = 0;
      let approvedDays: number;
      let pendingDays: number;
      let remainingDays: number;
      let hasInitialAllocation = Boolean(initialAlloc);

      if (useArchivedSnapshot && yearSnap) {
        archivedSnapshotCount += 1;
        permittedDays = initialAlloc ? initialAlloc.allocated_days : yearSnap.permitted_days;
        carryOverDays = 0;
        approvedDays = yearSnap.days_taken;
        pendingDays = isHistoricalYear ? 0 : livePending;
        const effectiveEnt = Math.max(0, permittedDays + adjustedDays);
        remainingDays = Math.max(0, effectiveEnt - approvedDays);
      } else {
        const resolved = resolvePolicyEntitlement(policy, null, initialAlloc);
        permittedDays = resolved.baseDays;
        carryOverDays = 0;
        hasInitialAllocation = resolved.hasInitialAllocation;
        approvedDays = liveApproved;
        pendingDays = livePending;
        const effectiveEnt = Math.max(0, permittedDays + adjustedDays);
        remainingDays = Math.max(0, effectiveEnt - approvedDays);
      }

      const totalEnt = Math.max(0, permittedDays + adjustedDays + carryOverDays);
      const projectedRemainingDays = Math.max(0, totalEnt - approvedDays - pendingDays);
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
        resetOnDec31: true,
        allowCarryOver: false,
        standardPermittedDays: policy.permittedDays,
        permittedDays,
        hasInitialAllocation,
        adjustedDays,
        adjustmentCount: matchingAdjustments.length,
        adjustments: matchingAdjustments,
        carryOverDays: 0,
        totalEntitlement: totalEnt,
        approvedDays,
        pendingDays,
        remainingDays,
        projectedRemainingDays,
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
 * specific leave type in each calendar year touched by the request (handling Dec 31 splits,
 * mid-year initial onboarding allocations, Super Admin balance adjustments, and 0 carry-forward).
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
  snapshots?: LeaveYearSnapshotRecord[];
  initialAllocations?: StaffInitialLeaveAllocationRecord[];
  adjustments?: LeaveBalanceAdjustmentRecord[];
  configuredHolidays?: PublicHolidayConfig[];
}): LeaveBalanceCheckResult {
  const policies =
    params.leaveTypes !== undefined ? params.leaveTypes : readCachedLeaveTypes();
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
  const targetKeysArr = Array.from(targetKeys);
  const initialAllocations =
    params.initialAllocations !== undefined
      ? params.initialAllocations
      : readCachedInitialLeaveAllocations();
  const adjustments =
    params.adjustments !== undefined
      ? params.adjustments
      : readCachedLeaveBalanceAdjustments();

  const yearBreakdowns = years.map((yr) => {
    const requestedDays = split[yr] || 0;
    const initialAlloc = findMatchingInitialAllocation(
      initialAllocations,
      targetKeysArr,
      yr,
      policy.code
    );
    const matchingAdjustments = getMatchingLeaveAdjustments(
      adjustments,
      targetKeysArr,
      yr,
      policy.code
    );
    const adjustedDays = matchingAdjustments.reduce((sum, a) => sum + a.delta_days, 0);

    const resolvedEntitlement = resolvePolicyEntitlement(policy, null, initialAlloc);
    const permittedDays = Math.max(0, resolvedEntitlement.baseDays + adjustedDays);

    let alreadyApproved = 0;
    let alreadyPending = 0;

    if (targetKeys.size > 0) {
      deduplicateLeaveReportInputs(params.leaveRequests).forEach((lr) => {
        const rawLr = lr as any;
        const lrCandidateKeys = [
          lr.employee_id,
          rawLr.requester_employee_id,
          rawLr.requester_user_id,
          rawLr.user_id,
          lr.employeeEmail,
          rawLr.employee_email,
          rawLr.requester_email,
        ]
          .map((k) => String(k || '').trim().toLowerCase())
          .filter(Boolean);
        if (!lrCandidateKeys.some((k) => targetKeys.has(k))) return;

        const lrPolicy = matchLeaveTypePolicy(lr.leave_type, policies);
        if (!lrPolicy || lrPolicy.code !== policy.code) return;

        const { startDate: lrStart, endDate: lrEnd } = resolvePolicyLeaveDates(lr);
        const daysInYr = calculateWorkingDaysInYear(
          lrStart,
          lrEnd,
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
      projectedRemaining < 0 ? Math.abs(projectedRemaining) : 0;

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
  const isHardBlocked = hasWarning;

  let message: string | null = null;
  if (hasWarning) {
    const breakdown = calculateUgandaLeaveBreakdown(
      params.startDate,
      params.endDate,
      params.configuredHolidays
    );
    const excludedItems: string[] = [];
    if (breakdown.weekendDays > 0) {
      excludedItems.push(
        `${breakdown.weekendDays} weekend day${breakdown.weekendDays === 1 ? '' : 's'}`
      );
    }
    if (breakdown.excludedHolidays.length > 0) {
      const uniqueHolidayNames = Array.from(
        new Set(breakdown.excludedHolidays.map((h) => String(h?.name || '').trim()).filter(Boolean))
      );
      excludedItems.push(...uniqueHolidayNames);
    }
    const excludedClause =
      excludedItems.length === 0
        ? ''
        : excludedItems.length === 1
        ? ` (excludes ${excludedItems[0]})`
        : excludedItems.length === 2
        ? ` (excludes ${excludedItems[0]} and ${excludedItems[1]})`
        : ` (excludes ${excludedItems.slice(0, -1).join(', ')}, and ${
            excludedItems[excludedItems.length - 1]
          })`;

    if (exceededYears.length === 1) {
      const b = exceededYears[0];
      const available = b.remainingBeforeRequest;
      const pending = b.alreadyPending;
      const requested = b.requestedDays;
      const shortfall = b.exceedsBy;
      const reqLabel = `${requested} day${requested === 1 ? '' : 's'} requested${excludedClause}`;
      const availLabel = `${available} day${available === 1 ? '' : 's'} available balance`;
      const shortfallLabel = `${shortfall} day${shortfall === 1 ? '' : 's'}`;
      message =
        pending > 0
          ? `Insufficient Balance: ${reqLabel} plus ${pending} pending day${
              pending === 1 ? '' : 's'
            } exceeds your ${availLabel} by ${shortfallLabel}. Adjust your dates or leave type before submitting.`
          : `Insufficient Balance: ${reqLabel} exceeds your ${availLabel} by ${shortfallLabel}. Adjust your dates or leave type before submitting.`;
    } else {
      const details = exceededYears
        .map((b) => {
          const available = b.remainingBeforeRequest;
          const pending = b.alreadyPending;
          const requested = b.requestedDays;
          const shortfall = b.exceedsBy;
          return pending > 0
            ? `${b.year}: ${requested} day${requested === 1 ? '' : 's'} requested plus ${pending} pending vs. ${available} available (shortfall: ${shortfall} day${
                shortfall === 1 ? '' : 's'
              })`
            : `${b.year}: ${requested} day${requested === 1 ? '' : 's'} requested vs. ${available} available (shortfall: ${shortfall} day${
                shortfall === 1 ? '' : 's'
              })`;
        })
        .join('; ');
      message = `Insufficient Balance: ${requestedDaysTotal} day${
        requestedDaysTotal === 1 ? '' : 's'
      } requested${excludedClause} exceeds your available ${policy.name} balance (${details}). Adjust your dates or leave type before submitting.`;
    }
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
    permitted_days: row.totalEntitlement,
    carried_over_days: 0,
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
        carried_over_days: 0,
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
        const updated = await pb
          .collection('leave_year_snapshots')
          .update(existingId, payload, { requestKey: null });
        savedRecords.push({
          ...rec,
          id: String(updated?.id || existingId),
          source: 'pocketbase',
        });
      } else {
        const created = await pb
          .collection('leave_year_snapshots')
          .create(payload, { requestKey: null });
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
    'Base / Initial Days',
    'Super Admin Adjustment Days',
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
        r.adjustedDays,
        0,
        r.totalEntitlement,
        r.approvedDays,
        r.pendingDays,
        r.remainingDays,
        `${r.utilizationPercent}%`,
        r.fromSnapshot ? `Archived Snapshot (${r.closedOn || `${r.year}-12-31`})` : 'Live Calculation',
        'Resets 31 Dec (0 carry-forward)',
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
