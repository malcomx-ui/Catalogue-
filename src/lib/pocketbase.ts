import PocketBase from 'pocketbase';

export const DEFAULT_POCKETBASE_URL = 'https://pb.mkadvocates.ug';

const rawEnvUrl =
  typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_POCKETBASE_URL
    ? String(import.meta.env.VITE_POCKETBASE_URL).trim()
    : '';

export const pocketbaseUrl: string = (rawEnvUrl || DEFAULT_POCKETBASE_URL).replace(/\/+$/, '');

export const pb = new PocketBase(pocketbaseUrl);
pb.autoCancellation(false);

export const isPocketBaseConfigured: boolean = Boolean(
  pocketbaseUrl &&
    (pocketbaseUrl.startsWith('https://') || pocketbaseUrl.startsWith('http://')) &&
    !pocketbaseUrl.includes('placeholder')
);

export function getPbAuthToken(): string {
  try {
    return pb.authStore.token || '';
  } catch {
    return '';
  }
}

export function getPbCurrentRecord(): Record<string, any> | null {
  try {
    return (pb.authStore.record as Record<string, any> | null) || null;
  } catch {
    return null;
  }
}

export function isCurrentPbRecordStrictSuperAdmin(): boolean {
  const rec = getPbCurrentRecord();
  if (!rec) return false;
  const email = String(rec.email || '').trim().toLowerCase();
  if (email === 'infosightug@gmail.com') return true;
  if (email === 'charlesmuhumuza@mkadvocates.ug') return false;
  const role = String(rec.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const roleId = String(rec.role_id || rec.roleId || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const roleTitle = String(rec.role_title || rec.roleTitle || '').trim().toLowerCase();
  if (
    role === 'managing_partner' ||
    roleId === 'role_managing_partner' ||
    roleId === 'managing_partner' ||
    roleTitle === 'managing partner'
  ) {
    return false;
  }
  if (
    role === 'super_admin' ||
    role === 'superadmin' ||
    roleId === 'role_super_admin' ||
    roleId === 'super_admin'
  ) {
    return true;
  }
  if (rec.is_super_admin === true || rec.isSuperAdmin === true) {
    const nonSuperRoles = new Set([
      'managing_partner',
      'role_managing_partner',
      'partner',
      'role_partner',
      'branch_admin',
      'office_admin',
      'administration_finance',
      'role_administration_finance',
      'finance_admin',
      'role_finance_admin',
      'finance_administration',
      'admin_finance_assistant',
      'finance_assistant',
      'team_lead',
      'lawyer',
      'advocate',
      'clerk',
      'hr_manager',
    ]);
    return !nonSuperRoles.has(role) && !nonSuperRoles.has(roleId);
  }
  return false;
}

const SYNTHETIC_ID_PREFIXES = [
  'local-',
  'local_',
  'case-',
  'mort-',
  'user-',
  'br-',
  'hr-',
  'ann-',
  'req-',
  'lt-',
  'lv-',
  'leave_',
  'leave-',
  'init-alloc-',
  'adj-',
  'snap-',
  'emp-',
  'seed-',
  'policy-',
  'default-',
  'ln-',
  'ftb-',
  'opb-',
];

export function isValidPocketBaseId(val?: string | null): boolean {
  if (!val) return false;
  const clean = String(val).trim();
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (SYNTHETIC_ID_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return false;
  }
  return clean.length >= 6;
}

export function isMissingCollectionError(err: any): boolean {
  if (!err) return false;
  const status = Number(err?.status ?? err?.response?.code ?? 0);
  const msg = String(err?.response?.message || err?.message || '').toLowerCase();
  if (
    msg.includes('missing collection context') ||
    msg.includes('missing or invalid collection context')
  ) {
    return true;
  }
  if (msg.includes("the requested resource wasn't found")) return false;
  return status === 404 && !msg;
}

export function formatPocketBaseError(err: any, fallback = 'Request failed'): string {
  if (!err) return fallback;
  const status = Number(err?.status ?? err?.response?.code ?? 0);
  const rawMsg = String(err?.response?.message || err?.message || '').trim();
  const rawLower = rawMsg.toLowerCase();
  const dataErrors = err?.response?.data;

  if (status === 0 && (err?.isAbort || !rawMsg || rawMsg === 'ClientResponseError' || rawLower.includes('something went wrong'))) {
    return 'Unable to reach the server right now. Please check your network connection and try again.';
  }

  if (
    rawLower.includes('not verified') ||
    rawLower.includes('unverified') ||
    rawLower.includes('verify your email') ||
    rawLower.includes('email verification')
  ) {
    return 'Account is not verified. Please contact your administrator.';
  }

  if (status === 400 && rawLower.includes('failed to authenticate')) {
    return 'Invalid email or password.';
  }

  if (dataErrors && typeof dataErrors === 'object') {
    if (dataErrors.oldPassword) {
      const detailMsg = String(dataErrors.oldPassword?.message || '').trim();
      const detailLower = detailMsg.toLowerCase();
      if (detailLower.includes('invalid') || detailLower.includes('incorrect') || detailLower.includes('wrong')) {
        return 'Current password is incorrect. Please check your current password and try again.';
      }
      return 'Current password is required to update this password. Enter the current password or contact a Super Administrator.';
    }
    const fieldMessages = Object.entries(dataErrors)
      .map(([field, detail]: [string, any]) => {
        const msg = String(detail?.message || detail || '').trim();
        return msg ? `${field}: ${msg}` : '';
      })
      .filter(Boolean);
    if (fieldMessages.length > 0) {
      return fieldMessages.join(' | ').replace(/\bPocketBase\b/gi, 'server');
    }
  }

  const sanitizedMsg = rawMsg.replace(/\bPocketBase\b/gi, 'server').trim();
  return sanitizedMsg || fallback.replace(/\bPocketBase\b/gi, 'server');
}

export function escapePbFilterValue(val: string): string {
  return String(val || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

const inFlightRequests = new Map<string, Promise<any>>();
const responseCache = new Map<string, { value: any; expiresAt: number }>();
export const OPTIONAL_MISSING_COLLECTIONS = [
  'firm_announcements',
  'cash_requisitions',
  'audit_logs',
  'mortgages',
] as const;
const knownMissingCollections = new Set<string>(OPTIONAL_MISSING_COLLECTIONS);
const knownBadSortKeys = new Set<string>();
const knownBadExpandKeys = new Set<string>();

function sanitizePbQueryOptions<T extends { sort?: string; filter?: string; fields?: string; expand?: string }>(
  collection: string,
  options?: T
): T | undefined {
  if (!options) return options;
  const next = { ...options };
  if (next.sort && knownBadSortKeys.has(`${collection}::${next.sort}`)) {
    delete next.sort;
  }
  if (next.expand && knownBadExpandKeys.has(`${collection}::${next.expand}`)) {
    delete next.expand;
  }
  return next;
}

export function markCollectionMissing(collection: string): void {
  if (collection) knownMissingCollections.add(collection);
}

export function clearCollectionMissing(collection: string): void {
  if (collection) knownMissingCollections.delete(collection);
}

export function isCollectionKnownMissing(collection: string): boolean {
  return Boolean(collection && knownMissingCollections.has(collection));
}

export function invalidatePbCache(prefix?: string): void {
  if (!prefix) {
    responseCache.clear();
    return;
  }
  const clean = String(prefix).trim();
  for (const key of Array.from(responseCache.keys())) {
    if (key.includes(clean)) {
      responseCache.delete(key);
    }
  }
  if (clean.includes('users') || clean.includes('employees')) {
    for (const key of Array.from(responseCache.keys())) {
      if (key.includes('pb:unified:directory')) {
        responseCache.delete(key);
      }
    }
  }
}

function getPbCacheAuthScope(): string {
  try {
    if (pb.authStore.isValid && pb.authStore.record?.id) {
      return `auth:${String(pb.authStore.record.id)}`;
    }
    if (pb.authStore.token) {
      return `tok:${String(pb.authStore.token).slice(-12)}`;
    }
  } catch {
    // ignore authStore access errors
  }
  return 'anon';
}

function isUnauthenticatedEmptyPbResult(result: any): boolean {
  try {
    if (pb.authStore.isValid && pb.authStore.token) return false;
  } catch {
    // treat as unauthenticated
  }
  if (Array.isArray(result) && result.length === 0) return true;
  if (result && typeof result === 'object') {
    if (Array.isArray(result.data) && result.data.length === 0 && !result.missingCollection) return true;
    if (Array.isArray(result.items) && result.items.length === 0 && !result.missingCollection) return true;
  }
  return false;
}

export async function cachedPbRequest<T>(
  cacheKey: string,
  fetcher: () => Promise<T>,
  ttlMs: number = 12000,
  skipCache: boolean = false
): Promise<T> {
  const scopedKey = `${getPbCacheAuthScope()}::${cacheKey}`;

  if (!skipCache && ttlMs > 0) {
    const cached = responseCache.get(scopedKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value as T;
    }
  }

  if (!skipCache) {
    const existingInFlight = inFlightRequests.get(scopedKey);
    if (existingInFlight) {
      return existingInFlight as Promise<T>;
    }
  }

  const promise = (async () => {
    const result = await fetcher();
    const hasResultError = Boolean(
      result && typeof result === 'object' && 'error' in (result as Record<string, any>) && (result as any).error
    );
    if (ttlMs > 0 && !hasResultError && !isUnauthenticatedEmptyPbResult(result)) {
      responseCache.set(scopedKey, {
        value: result,
        expiresAt: Date.now() + ttlMs,
      });
    }
    return result;
  })();

  inFlightRequests.set(scopedKey, promise);
  try {
    return await promise;
  } finally {
    if (inFlightRequests.get(scopedKey) === promise) {
      inFlightRequests.delete(scopedKey);
    }
  }
}

export interface SafePbListOptions {
  sort?: string;
  filter?: string;
  fields?: string;
  expand?: string;
  pageSize?: number;
  maxPages?: number;
  cacheKey?: string;
  cacheTtlMs?: number;
  skipCache?: boolean;
}

async function fetchAllPagesWithList<T = any>(
  collection: string,
  options?: { sort?: string; filter?: string; fields?: string; expand?: string; pageSize?: number; maxPages?: number }
): Promise<T[]> {
  const pageSize = Math.max(1, Math.min(500, Math.floor(options?.pageSize ?? 200)));
  const maxPages = Math.max(1, Math.floor(options?.maxPages ?? 100));
  const collected: T[] = [];

  for (let page = 1; page <= maxPages; page++) {
    const queryOpts: Record<string, any> = { requestKey: null };
    if (options?.sort) queryOpts.sort = options.sort;
    if (options?.filter) queryOpts.filter = options.filter;
    if (options?.fields) queryOpts.fields = options.fields;
    if (options?.expand) queryOpts.expand = options.expand;

    const res = await pb.collection(collection).getList(page, pageSize, queryOpts);
    const items = (res?.items as unknown as T[]) || [];
    collected.push(...items);

    const totalPages = Number(res?.totalPages || 0);
    const totalItems = Number(res?.totalItems || 0);
    const effectivePerPage = Math.max(1, Number(res?.perPage || pageSize));
    if (items.length === 0) {
      break;
    }
    if (totalPages > 0) {
      if (page >= totalPages) break;
    } else if (totalItems > 0) {
      if (collected.length >= totalItems) break;
    } else if (items.length < effectivePerPage) {
      break;
    }
  }

  return collected;
}

export async function safePbGetPage<T = any>(
  collection: string,
  page: number = 1,
  pageSize: number = 50,
  options?: {
    sort?: string;
    filter?: string;
    fields?: string;
    expand?: string;
    skipCache?: boolean;
    cacheTtlMs?: number;
    strictFilter?: boolean;
  }
): Promise<{
  items: T[];
  totalItems: number;
  totalPages: number;
  error: any | null;
  missingCollection?: boolean;
}> {
  if (knownMissingCollections.has(collection)) {
    return { items: [], totalItems: 0, totalPages: 0, error: null, missingCollection: true };
  }

  const safePage = Math.max(1, Math.floor(page));
  const safeSize = Math.max(1, Math.min(500, Math.floor(pageSize)));
  const sanitizedOptions = sanitizePbQueryOptions(collection, options);
  const cacheKey = `pb:page:${collection}:${safePage}:${safeSize}:${sanitizedOptions?.sort || ''}:${sanitizedOptions?.filter || ''}:${sanitizedOptions?.fields || ''}:${sanitizedOptions?.expand || ''}`;

  try {
    return await cachedPbRequest(
      cacheKey,
      async () => {
        try {
          const queryOpts: Record<string, any> = { requestKey: null };
          if (sanitizedOptions?.sort) queryOpts.sort = sanitizedOptions.sort;
          if (sanitizedOptions?.filter) queryOpts.filter = sanitizedOptions.filter;
          if (sanitizedOptions?.fields) queryOpts.fields = sanitizedOptions.fields;
          if (sanitizedOptions?.expand) queryOpts.expand = sanitizedOptions.expand;

          const res = await pb.collection(collection).getList(safePage, safeSize, queryOpts);
          return {
            items: (res?.items as unknown as T[]) || [],
            totalItems: Number(res?.totalItems || 0),
            totalPages: Number(res?.totalPages || 0),
            error: null,
          };
        } catch (err: any) {
          if (isMissingCollectionError(err)) {
            knownMissingCollections.add(collection);
            return { items: [], totalItems: 0, totalPages: 0, error: null, missingCollection: true };
          }
          const status = Number(err?.status ?? err?.response?.code ?? 0);
          if (
            status === 400 &&
            !(options?.strictFilter && sanitizedOptions?.filter) &&
            (sanitizedOptions?.sort || sanitizedOptions?.filter || sanitizedOptions?.expand)
          ) {
            if (sanitizedOptions?.expand) {
              knownBadExpandKeys.add(`${collection}::${sanitizedOptions.expand}`);
            } else if (sanitizedOptions?.sort && !sanitizedOptions?.filter) {
              knownBadSortKeys.add(`${collection}::${sanitizedOptions.sort}`);
            }
            try {
              const retryOpts: Record<string, any> = { requestKey: null };
              if (sanitizedOptions?.fields) retryOpts.fields = sanitizedOptions.fields;
              if (sanitizedOptions?.expand) {
                if (sanitizedOptions?.sort) retryOpts.sort = sanitizedOptions.sort;
                if (sanitizedOptions?.filter) retryOpts.filter = sanitizedOptions.filter;
              }
              const res = await pb.collection(collection).getList(safePage, safeSize, retryOpts);
              return {
                items: (res?.items as unknown as T[]) || [],
                totalItems: Number(res?.totalItems || 0),
                totalPages: Number(res?.totalPages || 0),
                error: null,
              };
            } catch (retryErr: any) {
              if (isMissingCollectionError(retryErr)) {
                knownMissingCollections.add(collection);
                return { items: [], totalItems: 0, totalPages: 0, error: null, missingCollection: true };
              }
              if (Number(retryErr?.status ?? retryErr?.response?.code ?? 0) === 400 && options?.expand) {
                try {
                  const bareOpts: Record<string, any> = { requestKey: null };
                  if (options?.fields) bareOpts.fields = options.fields;
                  const bareRes = await pb.collection(collection).getList(safePage, safeSize, bareOpts);
                  return {
                    items: (bareRes?.items as unknown as T[]) || [],
                    totalItems: Number(bareRes?.totalItems || 0),
                    totalPages: Number(bareRes?.totalPages || 0),
                    error: null,
                  };
                } catch (bareErr: any) {
                  return { items: [], totalItems: 0, totalPages: 0, error: bareErr };
                }
              }
              return { items: [], totalItems: 0, totalPages: 0, error: retryErr };
            }
          }
          return { items: [], totalItems: 0, totalPages: 0, error: err };
        }
      },
      options?.cacheTtlMs ?? 10000,
      options?.skipCache
    );
  } catch (err: any) {
    if (isMissingCollectionError(err)) {
      knownMissingCollections.add(collection);
      return { items: [], totalItems: 0, totalPages: 0, error: null, missingCollection: true };
    }
    return { items: [], totalItems: 0, totalPages: 0, error: err };
  }
}

export async function safePbCount(
  collection: string,
  filter?: string
): Promise<{ count: number; error: any | null; missingCollection?: boolean }> {
  const res = await safePbGetPage(collection, 1, 1, {
    filter,
    fields: 'id',
    cacheTtlMs: 12000,
  });
  return {
    count: res.totalItems,
    error: res.error,
    missingCollection: res.missingCollection,
  };
}

export async function safePbGetFullList<T = any>(
  collection: string,
  options?: SafePbListOptions
): Promise<{ data: T[]; error: any | null; missingCollection?: boolean }> {
  if (knownMissingCollections.has(collection)) {
    return { data: [], error: null, missingCollection: true };
  }

  const pageSize = Math.max(1, Math.min(200, Math.floor(options?.pageSize ?? 150)));
  const sanitizedOptions = sanitizePbQueryOptions(collection, options);
  const cacheKey =
    options?.cacheKey ||
    `pb:list:${collection}:${pageSize}:${sanitizedOptions?.sort || ''}:${sanitizedOptions?.filter || ''}:${sanitizedOptions?.fields || ''}:${sanitizedOptions?.expand || ''}`;

  return cachedPbRequest(
    cacheKey,
    async () => {
      try {
        const records = await fetchAllPagesWithList<T>(collection, {
          sort: sanitizedOptions?.sort,
          filter: sanitizedOptions?.filter,
          fields: sanitizedOptions?.fields,
          expand: sanitizedOptions?.expand,
          pageSize,
          maxPages: options?.maxPages,
        });
        return { data: records, error: null };
      } catch (err: any) {
        if (isMissingCollectionError(err)) {
          knownMissingCollections.add(collection);
          return { data: [], error: null, missingCollection: true };
        }
        const status = Number(err?.status ?? err?.response?.code ?? 0);
        if (status === 400 && (sanitizedOptions?.sort || sanitizedOptions?.filter || sanitizedOptions?.expand)) {
          try {
            // If expand was provided, first retry without expand while keeping sort + filter
            if (sanitizedOptions?.expand) {
              knownBadExpandKeys.add(`${collection}::${sanitizedOptions.expand}`);
              const records = await fetchAllPagesWithList<T>(collection, {
                sort: sanitizedOptions?.sort,
                filter: sanitizedOptions?.filter,
                fields: sanitizedOptions?.fields,
                pageSize,
                maxPages: options?.maxPages,
              });
              return { data: records, error: null };
            }
            // Otherwise try keeping filter without sort if both were supplied
            if (sanitizedOptions?.sort) {
              knownBadSortKeys.add(`${collection}::${sanitizedOptions.sort}`);
            }
            const retryWithoutSort =
              sanitizedOptions?.sort && sanitizedOptions?.filter
                ? {
                    filter: sanitizedOptions.filter,
                    fields: sanitizedOptions.fields,
                    pageSize,
                    maxPages: options?.maxPages,
                  }
                : {
                    fields: sanitizedOptions?.fields,
                    pageSize,
                    maxPages: options?.maxPages,
                  };
            const records = await fetchAllPagesWithList<T>(collection, retryWithoutSort);
            return { data: records, error: null };
          } catch (retryErr: any) {
            if (isMissingCollectionError(retryErr)) {
              knownMissingCollections.add(collection);
              return { data: [], error: null, missingCollection: true };
            }
            // If sort or filter caused 400 after stripping expand, retry without sort first, then bare pagination
            if (Number(retryErr?.status ?? retryErr?.response?.code ?? 0) === 400 && sanitizedOptions?.sort && sanitizedOptions?.filter) {
              knownBadSortKeys.add(`${collection}::${sanitizedOptions.sort}`);
              try {
                const noSortRecords = await fetchAllPagesWithList<T>(collection, {
                  filter: sanitizedOptions.filter,
                  fields: sanitizedOptions?.fields,
                  pageSize,
                  maxPages: options?.maxPages,
                });
                return { data: noSortRecords, error: null };
              } catch (noSortErr: any) {
                if (isMissingCollectionError(noSortErr)) {
                  knownMissingCollections.add(collection);
                  return { data: [], error: null, missingCollection: true };
                }
              }
            }
            if (Number(retryErr?.status ?? retryErr?.response?.code ?? 0) === 400 && (options?.filter || options?.sort)) {
              if (sanitizedOptions?.sort) {
                knownBadSortKeys.add(`${collection}::${sanitizedOptions.sort}`);
              }
              try {
                const bareRecords = await fetchAllPagesWithList<T>(collection, {
                  fields: options?.fields,
                  pageSize,
                  maxPages: options?.maxPages,
                });
                return { data: bareRecords, error: null };
              } catch (bareErr: any) {
                if (isMissingCollectionError(bareErr)) {
                  knownMissingCollections.add(collection);
                  return { data: [], error: null, missingCollection: true };
                }
                return { data: [], error: bareErr };
              }
            }
            return { data: [], error: retryErr };
          }
        }
        return { data: [], error: err };
      }
    },
    options?.cacheTtlMs ?? 10000,
    options?.skipCache
  );
}

export async function safePbCreate<T = any>(
  collection: string,
  payload: Record<string, any>
): Promise<{ data: T | null; error: any | null; missingCollection?: boolean }> {
  if (knownMissingCollections.has(collection)) {
    return { data: null, error: null, missingCollection: true };
  }
  try {
    const record = await pb.collection(collection).create(payload);
    invalidatePbCache(`pb:`);
    return { data: record as unknown as T, error: null };
  } catch (err: any) {
    if (isMissingCollectionError(err)) {
      knownMissingCollections.add(collection);
      return { data: null, error: null, missingCollection: true };
    }
    return { data: null, error: err };
  }
}

function extractEmbeddedLeaveStage(record: any): string {
  const fields = [record?.workflow_meta, record?.notes, record?.reason];
  for (const field of fields) {
    if (typeof field !== 'string') continue;
    const markerIdx = field.lastIndexOf('[MK_LEAVE_META]:');
    if (markerIdx < 0) continue;
    try {
      const rawJson = field.slice(markerIdx + '[MK_LEAVE_META]:'.length).trim();
      const parsed = JSON.parse(rawJson);
      const stage = String(parsed?.st || parsed?.workflowStage || '').trim().toLowerCase();
      if (stage) return stage;
    } catch {
      // ignore malformed embedded metadata
    }
  }
  return '';
}

function isProtectedApprovedRecord(collection: string, record: any): boolean {
  if (!record || typeof record !== 'object') return false;
  const statusNorm = String(record.status ?? '').trim().toLowerCase();
  const embeddedStage =
    collection === 'leave_requests' ? extractEmbeddedLeaveStage(record) : '';
  const stageNorm = String(
    record.workflow_stage ?? record.stage ?? embeddedStage ?? ''
  )
    .trim()
    .toLowerCase();

  if (collection === 'leave_requests') {
    if (stageNorm === 'approved') return true;
    if (
      (statusNorm === 'approved' || statusNorm === 'active' || statusNorm === 'on leave') &&
      stageNorm !== 'level1_approved' &&
      stageNorm !== 'awaiting_final_approval' &&
      stageNorm !== 'forwarded'
    ) {
      return true;
    }
    return false;
  }

  if (collection === 'requisitions' || collection === 'cash_requisitions') {
    return (
      statusNorm === 'approved' ||
      statusNorm === 'disbursed' ||
      stageNorm === 'approved' ||
      stageNorm === 'disbursed'
    );
  }

  return false;
}

async function assertNotApprovedLeaveOrRequisition(
  collection: string,
  id: string
): Promise<{ blocked: boolean; error?: { status: number; message: string } }> {
  if (
    collection !== 'leave_requests' &&
    collection !== 'requisitions' &&
    collection !== 'cash_requisitions'
  ) {
    return { blocked: false };
  }
  if (!isValidPocketBaseId(id)) {
    return { blocked: false };
  }
  try {
    const existing = await pb.collection(collection).getOne(id, { requestKey: null });
    if (isProtectedApprovedRecord(collection, existing)) {
      const entityLabel =
        collection === 'leave_requests' ? 'Approved leave requests' : 'Approved requisitions';
      return {
        blocked: true,
        error: {
          status: 403,
          message: `${entityLabel} cannot be edited, withdrawn, or deleted.`,
        },
      };
    }
  } catch {
    // If record cannot be fetched (404/network), allow normal error handling downstream
  }
  return { blocked: false };
}

export async function safePbUpdate<T = any>(
  collection: string,
  id: string,
  payload: Record<string, any>
): Promise<{ data: T | null; error: any | null; missingCollection?: boolean }> {
  if (knownMissingCollections.has(collection)) {
    return { data: null, error: null, missingCollection: true };
  }
  const approvalGuard = await assertNotApprovedLeaveOrRequisition(collection, id);
  if (approvalGuard.blocked) {
    return { data: null, error: approvalGuard.error };
  }
  try {
    const record = await pb.collection(collection).update(id, payload);
    invalidatePbCache(`pb:`);
    return { data: record as unknown as T, error: null };
  } catch (err: any) {
    if (isMissingCollectionError(err)) {
      knownMissingCollections.add(collection);
      return { data: null, error: null, missingCollection: true };
    }
    return { data: null, error: err };
  }
}

export async function safePbDelete(
  collection: string,
  id: string
): Promise<{ success: boolean; error: any | null; missingCollection?: boolean }> {
  if (knownMissingCollections.has(collection)) {
    return { success: false, error: null, missingCollection: true };
  }
  const approvalGuard = await assertNotApprovedLeaveOrRequisition(collection, id);
  if (approvalGuard.blocked) {
    return { success: false, error: approvalGuard.error };
  }
  if (
    (collection === 'employees' || collection === 'users') &&
    getPbCurrentRecord() &&
    !isCurrentPbRecordStrictSuperAdmin()
  ) {
    return {
      success: false,
      error: {
        status: 403,
        message: 'Restricted: Only Super Administrators can delete staff or employee records.',
      },
    };
  }
  try {
    await pb.collection(collection).delete(id);
    invalidatePbCache(`pb:`);
    return { success: true, error: null };
  } catch (err: any) {
    if (isMissingCollectionError(err)) {
      knownMissingCollections.add(collection);
      return { success: false, error: null, missingCollection: true };
    }
    return { success: false, error: err };
  }
}

const OPTIONAL_USER_EXTRA_FIELDS = [
  'can_approve_leave',
  'is_level1_approver',
  'is_level2_approver',
  'is_final_approver',
  'is_suspended',
  'suspended_reason',
  'has_user_account',
  'is_system_user',
  'employee_id',
  'role_id',
  'job_title',
  'date_of_birth',
  'dob',
] as const;

function normalizeReturnedUserRoleRecord(record: any, requestedPayload: Record<string, any>): any {
  if (!record || typeof record !== 'object') return record;
  const reqRole = String(requestedPayload?.role || '').trim();
  const reqRoleLower = reqRole.toLowerCase();
  const reqRoleId = String(requestedPayload?.role_id || '').trim();
  const reqRoleIdLower = reqRoleId.toLowerCase();
  const reqTitle = String(requestedPayload?.role_title || '').trim();
  const recTitle = String(record?.role_title || reqTitle || '').trim();
  const recTitleLower = recTitle.toLowerCase();
  const recEmail = String(record?.email || requestedPayload?.email || '').trim().toLowerCase();

  const suspensionPreserveExtras: Record<string, any> = {
    ...(requestedPayload?.is_suspended !== undefined
      ? { is_suspended: Boolean(requestedPayload.is_suspended) }
      : {}),
    ...(requestedPayload?.suspended_reason !== undefined
      ? { suspended_reason: requestedPayload.suspended_reason }
      : {}),
    ...(requestedPayload?.can_approve_leave !== undefined
      ? { can_approve_leave: Boolean(requestedPayload.can_approve_leave) }
      : {}),
    ...(requestedPayload?.is_level1_approver !== undefined
      ? { is_level1_approver: Boolean(requestedPayload.is_level1_approver) }
      : {}),
    ...(requestedPayload?.is_level2_approver !== undefined
      ? { is_level2_approver: Boolean(requestedPayload.is_level2_approver) }
      : {}),
    ...(requestedPayload?.is_final_approver !== undefined
      ? { is_final_approver: Boolean(requestedPayload.is_final_approver) }
      : {}),
    ...(requestedPayload?.job_title !== undefined
      ? { job_title: requestedPayload.job_title }
      : {}),
  };

  if (
    recEmail === 'charlesmuhumuza@mkadvocates.ug' ||
    reqRoleLower === 'managing_partner' ||
    reqRoleIdLower === 'role-managing-partner' ||
    recTitleLower === 'managing partner' ||
    recTitleLower === 'managing_partner'
  ) {
    return {
      ...record,
      role: 'managing_partner',
      role_id: 'role-managing-partner',
      role_title:
        reqTitle && !reqTitle.toLowerCase().includes('super admin')
          ? reqTitle
          : record?.role_title && !String(record.role_title).toLowerCase().includes('super admin')
          ? record.role_title
          : 'Managing Partner',
      is_super_admin: false,
      ...suspensionPreserveExtras,
    };
  }
  if (
    reqRoleLower === 'administration_finance' ||
    reqRoleLower === 'finance_admin' ||
    reqRoleLower === 'finance-admin' ||
    reqRoleLower === 'finance_administration' ||
    reqRoleLower === 'finance-administration' ||
    reqRoleIdLower === 'role-administration-finance' ||
    reqRoleIdLower === 'role-finance-admin' ||
    reqRoleIdLower === 'role_finance_admin' ||
    recTitleLower === 'administration & finance' ||
    recTitleLower === 'administration and finance' ||
    recTitleLower === 'finance & administration' ||
    recTitleLower === 'finance and administration' ||
    recTitleLower === 'administration_finance' ||
    recTitleLower === 'finance_admin' ||
    recTitleLower === 'finance_administration' ||
    recTitleLower === 'finance-administration'
  ) {
    const cleanDisplayTitle =
      reqTitle &&
      reqTitle.toLowerCase() !== 'finance_administration' &&
      reqTitle.toLowerCase() !== 'finance_admin'
        ? reqTitle
        : 'Administration & Finance';
    return {
      ...record,
      role: 'administration_finance',
      role_id: 'role-administration-finance',
      role_title: cleanDisplayTitle,
      is_super_admin: false,
      is_branch_admin: false,
      ...suspensionPreserveExtras,
    };
  }
  if (
    reqRoleLower === 'finance_assistant' ||
    reqRoleIdLower === 'role-finance-assistant' ||
    recTitleLower === 'finance assistant' ||
    recTitleLower === 'finance_assistant'
  ) {
    return {
      ...record,
      role: 'finance_assistant',
      role_id: 'role-finance-assistant',
      role_title: reqTitle || record?.role_title || 'Finance Assistant',
      ...suspensionPreserveExtras,
    };
  }

  // Preserve explicitly requested role, role_id, role_title, and admin/suspension flags if PocketBase omitted unknown fields or used a select fallback
  const hasRequestedRole = Boolean(reqRole || reqRoleId || reqTitle);
  if (!hasRequestedRole) {
    return Object.keys(suspensionPreserveExtras).length > 0
      ? { ...record, ...suspensionPreserveExtras }
      : record;
  }

  return {
    ...record,
    ...(reqRole ? { role: reqRole } : {}),
    ...(reqRoleId ? { role_id: reqRoleId } : {}),
    ...(reqTitle ? { role_title: reqTitle } : {}),
    ...(requestedPayload?.is_super_admin !== undefined ? { is_super_admin: Boolean(requestedPayload.is_super_admin) } : {}),
    ...(requestedPayload?.is_branch_admin !== undefined ? { is_branch_admin: Boolean(requestedPayload.is_branch_admin) } : {}),
    ...suspensionPreserveExtras,
  };
}

function getSchemaFallbackRoles(rawRole: string, rawRoleId: string, rawTitle: string): string[] {
  const role = rawRole.trim().toLowerCase();
  const roleId = rawRoleId.trim().toLowerCase();
  const title = rawTitle.trim().toLowerCase();
  const candidates: string[] = [];
  const push = (r: string) => {
    if (r && r !== role && !candidates.includes(r)) candidates.push(r);
  };

  if (
    role === 'super_admin' ||
    role === 'superadmin' ||
    role === 'system_admin' ||
    roleId === 'role-super-admin' ||
    title === 'super admin (it coordinator)' ||
    title === 'super admin'
  ) {
    push('admin');
    push('partner');
    push('lawyer');
  } else if (
    role === 'administration_finance' ||
    role === 'finance_admin' ||
    role === 'finance-admin' ||
    role === 'finance_administration' ||
    role === 'finance-administration' ||
    roleId === 'role-administration-finance' ||
    roleId === 'role-finance-admin' ||
    roleId === 'role_finance_admin' ||
    title === 'administration & finance' ||
    title === 'finance & administration' ||
    title === 'finance_administration' ||
    title === 'finance_admin'
  ) {
    push('finance_admin');
    push('administration_finance');
    push('admin_finance_assistant');
    push('admin');
    push('lawyer');
  } else if (role === 'finance_assistant' || roleId === 'role-finance-assistant' || title === 'finance assistant') {
    push('admin_finance_assistant');
    push('lawyer');
  } else if (role === 'managing_partner' || roleId === 'role-managing-partner' || title === 'managing partner') {
    push('partner');
    push('admin');
    push('lawyer');
  } else if (role === 'branch_admin' || roleId === 'role-admin' || role === 'office_admin') {
    push('admin');
    push('lawyer');
  } else if (role === 'admin') {
    push('branch_admin');
    push('lawyer');
  } else if (role === 'lawyer' || role === 'advocate' || roleId === 'role-advocate') {
    push('lawyer');
    push('advocate');
    push('staff');
    push('user');
  } else if (
    role === 'admin_finance_assistant' ||
    roleId === 'role-admin-finance-assistant' ||
    role === 'team_lead' ||
    roleId === 'role-team-lead' ||
    role === 'clerk' ||
    roleId === 'role-clerk' ||
    role === 'partner' ||
    roleId === 'role-partner' ||
    role.startsWith('role-custom-') ||
    roleId.startsWith('role-custom-')
  ) {
    push('lawyer');
    push('staff');
  } else if (role) {
    push('lawyer');
    push('staff');
  }
  return candidates;
}

/**
 * Safely creates or updates a PocketBase `users` record.
 * - First attempts the exact payload (preserving `role`, `role_id`, and `role_title`).
 * - If PocketBase returns HTTP 400 validation errors on `role` (restricted select options) or
 *   rejects any non-auth schema field, iteratively cycles compatible fallback roles and prunes
 *   rejected fields while preserving canonical `role`, `role_id`, and `role_title` on the result.
 */
export async function writePocketBaseUserRecord(
  writer: (payload: Record<string, any>) => Promise<any>,
  payload: Record<string, any>
): Promise<any> {
  try {
    const saved = await writer(payload);
    invalidatePbCache('pb:');
    return normalizeReturnedUserRoleRecord(saved, payload);
  } catch (primaryErr: any) {
    const status = Number(primaryErr?.status ?? primaryErr?.response?.code ?? 0);
    if (status !== 400) {
      throw primaryErr;
    }

    const initialDataErrors = primaryErr?.response?.data || primaryErr?.data?.data || {};
    const hasAuthFieldError = Boolean(
      initialDataErrors?.oldPassword ||
        initialDataErrors?.password ||
        initialDataErrors?.passwordConfirm ||
        initialDataErrors?.email
    );
    const nonAuthErrorKeys = Object.keys(initialDataErrors).filter(
      (k) => !['oldPassword', 'password', 'passwordConfirm', 'email'].includes(k)
    );
    // Do not mask genuine password/oldPassword/email errors behind role/optional-field retries
    if (hasAuthFieldError && nonAuthErrorKeys.length === 0) {
      throw primaryErr;
    }

    const reqRole = String(payload?.role || '').trim();
    const reqRoleId = String(payload?.role_id || '').trim();
    const reqTitle = String(payload?.role_title || '').trim();
    const fallbackQueue = getSchemaFallbackRoles(reqRole, reqRoleId, reqTitle);
    const isAdminFinanceTarget = fallbackQueue.includes('finance_admin') || reqRole.toLowerCase() === 'finance_admin';
    let triedAdminFinanceTitleFallback = false;

    let attemptPayload: Record<string, any> = { ...payload };
    let lastErr: any = primaryErr;
    let currentErrors: Record<string, any> = initialDataErrors;

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const next: Record<string, any> = { ...attemptPayload };
      let changed = false;
      const errKeys = Object.keys(currentErrors || {});

      if (errKeys.length === 0) {
        if (fallbackQueue.length > 0) {
          next.role = fallbackQueue.shift();
          changed = true;
        } else {
          for (const field of OPTIONAL_USER_EXTRA_FIELDS) {
            if (field in next) {
              delete next[field];
              changed = true;
            }
          }
          if (!changed && 'role' in next) {
            delete next.role;
            changed = true;
          }
        }
      } else {
        for (const key of errKeys) {
          if (['oldPassword', 'password', 'passwordConfirm', 'email'].includes(key)) {
            continue;
          }
          if (key === 'role') {
            if (fallbackQueue.length > 0) {
              next.role = fallbackQueue.shift();
              changed = true;
            } else if ('role' in next) {
              delete next.role;
              changed = true;
            }
          } else if (key === 'role_title' && isAdminFinanceTarget && !triedAdminFinanceTitleFallback) {
            next.role_title = 'finance_administration';
            triedAdminFinanceTitleFallback = true;
            changed = true;
          } else if (key in next) {
            delete next[key];
            changed = true;
          }
        }
      }

      if (!changed) break;

      attemptPayload = next;
      try {
        const savedRetry = await writer(attemptPayload);
        invalidatePbCache('pb:');
        return normalizeReturnedUserRoleRecord(savedRetry, payload);
      } catch (retryErr: any) {
        lastErr = retryErr;
        const retryStatus = Number(retryErr?.status ?? retryErr?.response?.code ?? 0);
        if (retryStatus !== 400) {
          throw retryErr;
        }
        currentErrors = retryErr?.response?.data || retryErr?.data?.data || {};
      }
    }

    throw lastErr;
  }
}

export default pb;
