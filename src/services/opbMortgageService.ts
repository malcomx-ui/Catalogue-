import {
  pb,
  isMissingCollectionError,
  clearCollectionMissing,
  formatPocketBaseError,
  safePbGetFullList,
  safePbGetPage,
  isValidPocketBaseId,
  cachedPbRequest,
  invalidatePbCache,
  getPbAuthToken,
} from '../lib/pocketbase';
import {
  getEffectiveUser,
  isUserAdmin,
  canUserModifyMortgage,
  canUserImportMortgages,
  resolveBranchMeta,
} from '../lib/supabase';
import { showCleanMessage } from '../utils/notification';

export const OPB_MORTGAGES_COLLECTION = 'opb_mortgages';
export const OPB_MORTGAGES_API_BASE = '/api/opb-mortgages';
export const OPB_BANK_NAME = 'Opportunity Bank';

const OPB_LOCAL_STORAGE_KEY = 'mk_opb_mortgages_cache_v1';
const missingOpbCollections = new Set<string>();

export interface OpbMortgageRecord {
  id: string;
  bank_name: string;
  client_bank_name: string;
  branch_id?: string;
  branch_name?: string;
  record_year?: number;
  month_sheet?: string;
  status?: string;
  metadata?: Record<string, any>;
  bank_specific_data?: Record<string, any>;
  created_at?: string;
  updated_at?: string;
  [key: string]: any;
}

const isValidPbId = (val?: string | null): boolean => isValidPocketBaseId(val);

async function buildOpbAuthHeaders(userProfile?: any): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const effectiveUser = getEffectiveUser(userProfile);
  if (effectiveUser?.id) headers['x-user-id'] = String(effectiveUser.id);
  if (effectiveUser?.email) headers['x-user-email'] = String(effectiveUser.email);
  if (effectiveUser?.name) headers['x-user-name'] = String(effectiveUser.name);
  if (effectiveUser?.roleId || effectiveUser?.role) {
    headers['x-user-role'] = String(effectiveUser.roleId || effectiveUser.role);
  }
  if (effectiveUser?.branchId) headers['x-user-branch-id'] = String(effectiveUser.branchId);
  try {
    const token = getPbAuthToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } catch {
    // ignore
  }
  return headers;
}

function readLocalOpbMortgages(): OpbMortgageRecord[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(OPB_LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalOpbMortgages(items: OpbMortgageRecord[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(OPB_LOCAL_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

function upsertLocalOpbMortgage(record: OpbMortgageRecord): OpbMortgageRecord {
  const existing = readLocalOpbMortgages();
  const idx = existing.findIndex((item) => String(item.id) === String(record.id));
  if (idx >= 0) {
    existing[idx] = { ...existing[idx], ...record };
  } else {
    existing.unshift(record);
  }
  writeLocalOpbMortgages(existing);
  return record;
}

function upsertLocalOpbBatch(records: OpbMortgageRecord[]): void {
  if (!Array.isArray(records) || records.length === 0) return;
  const existing = readLocalOpbMortgages();
  const byId = new Map<string, OpbMortgageRecord>();
  existing.forEach((item) => {
    if (item?.id) byId.set(String(item.id), item);
  });
  records.forEach((rec) => {
    if (!rec?.id) return;
    const prev = byId.get(String(rec.id));
    byId.set(String(rec.id), prev ? { ...prev, ...rec } : rec);
  });
  writeLocalOpbMortgages(Array.from(byId.values()));
}

function deleteLocalOpbMortgage(id: string): void {
  const filtered = readLocalOpbMortgages().filter((item) => String(item.id) !== String(id));
  writeLocalOpbMortgages(filtered);
}

function parseMetaObj(raw: any): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' ? { ...raw } : {};
}

const OPB_VALID_STATUSES = [
  'Active',
  'Processing',
  'Completed',
  'Pending Valuation',
  'On Hold',
  'Under Preparation',
  'Sent for Registration',
  'Registered',
  'Pending Release',
  'Discharged',
];

export function normalizeOpbStatus(rawStatus?: any, hasReturnDate = false): string {
  const raw = String(rawStatus ?? '').trim();
  if (!raw) return hasReturnDate ? 'Completed' : 'Active';
  const exact = OPB_VALID_STATUSES.find((s) => s.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;
  const firstSegment = raw.split(/[\/|,;]+/)[0].trim().toLowerCase();
  const segMatch = OPB_VALID_STATUSES.find((s) => s.toLowerCase() === firstSegment);
  if (segMatch) return segMatch;
  const lower = raw.toLowerCase();
  if (lower.includes('discharg')) return 'Discharged';
  if (lower.includes('complet') || lower.includes('return')) return 'Completed';
  if (lower.includes('sent')) return 'Sent for Registration';
  if (lower.includes('regist')) return 'Registered';
  if (lower.includes('release')) return 'Pending Release';
  if (lower.includes('valuat')) return 'Pending Valuation';
  if (lower.includes('hold')) return 'On Hold';
  if (lower.includes('prepar')) return 'Under Preparation';
  if (lower.includes('process')) return 'Processing';
  return hasReturnDate ? 'Completed' : 'Active';
}

export function normalizeOpbRecord(raw: any): OpbMortgageRecord {
  const meta = parseMetaObj(raw?.metadata);
  const bsd = parseMetaObj(raw?.bank_specific_data || meta.bank_specific_data);
  const created = raw?.created_at || raw?.created || new Date().toISOString();
  const updated = raw?.updated_at || raw?.updated || created;
  const yearVal =
    Number(raw?.record_year || meta.record_year) ||
    (created ? new Date(created).getFullYear() : new Date().getFullYear());

  return {
    ...meta,
    ...raw,
    id: String(raw?.id || ''),
    bank_name: OPB_BANK_NAME,
    client_bank_name: OPB_BANK_NAME,
    branch_id: String(raw?.branch_id || meta.branch_id || '').trim(),
    branch_name: String(raw?.branch_name || meta.branch_name || '').trim(),
    record_year: yearVal,
    month_sheet: String(raw?.month_sheet || meta.month_sheet || '').trim(),
    status: normalizeOpbStatus(raw?.status || meta.status, Boolean(raw?.date_of_return || meta.date_of_return)),
    metadata: meta,
    bank_specific_data: Object.keys(bsd).length > 0 ? bsd : undefined,
    created_at: created,
    updated_at: updated,
  };
}

function buildOpbPbPayload(record: Record<string, any>): Record<string, any> {
  const {
    id: _id,
    collectionId: _cid,
    collectionName: _cname,
    created: _created,
    updated: _updated,
    expand: _expand,
    _clientCloudSaved,
    _rowIndex,
    _hasUuid,
    ...rest
  } = record || {};

  const existingMeta = parseMetaObj(rest.metadata);
  const bsd = parseMetaObj(rest.bank_specific_data);
  const mergedMeta: Record<string, any> = {
    ...existingMeta,
    bank_name: OPB_BANK_NAME,
    client_bank_name: OPB_BANK_NAME,
    ...(rest.branch_id ? { branch_id: rest.branch_id } : {}),
    ...(rest.branch_name ? { branch_name: rest.branch_name } : {}),
    ...(rest.record_year ? { record_year: Number(rest.record_year) } : {}),
    ...(rest.month_sheet ? { month_sheet: rest.month_sheet } : {}),
    ...(Object.keys(bsd).length > 0 ? { bank_specific_data: bsd } : {}),
  };

  return {
    ...rest,
    bank_name: OPB_BANK_NAME,
    client_bank_name: OPB_BANK_NAME,
    metadata: mergedMeta,
  };
}

async function safeOpbPbMutation(
  operation: 'create' | 'update',
  payload: Record<string, any>,
  recordId?: string
): Promise<{ data: any | null; error: { message: string; missingCollection?: boolean } | null }> {
  const attemptBody: Record<string, any> = { ...payload };
  let lastErr: any = null;

  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const saved =
        operation === 'update' && recordId
          ? await pb.collection(OPB_MORTGAGES_COLLECTION).update(recordId, attemptBody, { requestKey: null })
          : await pb.collection(OPB_MORTGAGES_COLLECTION).create(attemptBody, { requestKey: null });
      missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
      clearCollectionMissing(OPB_MORTGAGES_COLLECTION);
      return { data: saved, error: null };
    } catch (err: any) {
      lastErr = err;
      if (isMissingCollectionError(err)) {
        missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
        return {
          data: null,
          error: {
            message:
              'Collection opb_mortgages has not been created in the central database yet. Records were saved to the firm register; create the opb_mortgages collection to enable cross-computer sync.',
            missingCollection: true,
          },
        };
      }
      const fieldErrors = err?.response?.data || err?.data?.data;
      if (err?.status === 400 && fieldErrors && typeof fieldErrors === 'object') {
        const badKeys = Object.keys(fieldErrors);
        let pruned = false;
        for (const k of badKeys) {
          if (k in attemptBody) {
            delete attemptBody[k];
            pruned = true;
          }
        }
        if (pruned && Object.keys(attemptBody).length > 0) {
          continue;
        }
      }
      break;
    }
  }

  return {
    data: null,
    error: { message: formatPocketBaseError(lastErr, 'Failed to write to opb_mortgages.') },
  };
}

export function invalidateOpbMortgageCache(): void {
  invalidatePbCache(`pb:list:${OPB_MORTGAGES_COLLECTION}`);
  invalidatePbCache(`pb:page:${OPB_MORTGAGES_COLLECTION}`);
  invalidatePbCache('opb:mortgages:');
  invalidatePbCache('mortgage:summaries:');
}

export const OpbMortgageService = {
  async fetchOpbMortgages(
    userProfile?: any,
    options?: { branchId?: string; branchName?: string; forceRefresh?: boolean }
  ): Promise<OpbMortgageRecord[]> {
    const effectiveUser = getEffectiveUser(userProfile);
    const activeUserKey = String(effectiveUser?.id || effectiveUser?.email || 'anon').trim().toLowerCase();
    const cacheKey = `opb:mortgages:all:${activeUserKey}:${options?.branchId || 'all'}`;

    return cachedPbRequest(
      cacheKey,
      async () => {
        const byId = new Map<string, OpbMortgageRecord>();

        const mergeItem = (raw: any) => {
          if (!raw) return;
          const norm = normalizeOpbRecord(raw);
          if (!norm.id) return;
          const prev = byId.get(norm.id);
          byId.set(norm.id, prev ? normalizeOpbRecord({ ...prev, ...norm }) : norm);
        };

        // 1. Read directly from independent `opb_mortgages` collection
        if (options?.forceRefresh) {
          missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
          clearCollectionMissing(OPB_MORTGAGES_COLLECTION);
        }
        if (!missingOpbCollections.has(OPB_MORTGAGES_COLLECTION)) {
          try {
            const pbRes = await safePbGetFullList<any>(OPB_MORTGAGES_COLLECTION, {
              sort: '-created',
              pageSize: 150,
              skipCache: options?.forceRefresh,
            });
            if (pbRes.missingCollection) {
              missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
            } else if (Array.isArray(pbRes.data)) {
              missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
              pbRes.data.forEach(mergeItem);
            }
          } catch {
            // handled gracefully below via server endpoint
          }
        }

        // 2. Merge independent central server endpoint `/api/opb-mortgages`
        try {
          const authHeaders = await buildOpbAuthHeaders(effectiveUser);
          const url = options?.forceRefresh
            ? `${OPB_MORTGAGES_API_BASE}?sync=1`
            : OPB_MORTGAGES_API_BASE;
          const res = await fetch(url, { headers: authHeaders });
          const ct = res.headers.get('content-type') || '';
          if (res.ok && ct.includes('application/json')) {
            const json = await res.json();
            if (Array.isArray(json?.data)) {
              json.data.forEach(mergeItem);
            }
          }
        } catch {
          // Optional local backend unavailable in static deployments
        }

        // 3. Merge isolated OPB browser cache (only if server/cloud returned no newer copy)
        readLocalOpbMortgages().forEach((item) => {
          if (item?.id && !byId.has(String(item.id))) {
            mergeItem(item);
          }
        });

        const results = Array.from(byId.values());
        if (results.length > 0) {
          writeLocalOpbMortgages(results);
        }
        return results;
      },
      15000,
      options?.forceRefresh
    );
  },

  async fetchOpbMortgagesPage(
    userProfile?: any,
    options?: {
      page?: number;
      pageSize?: number;
      branchId?: string;
      branchName?: string;
      forceRefresh?: boolean;
    }
  ): Promise<{
    data: OpbMortgageRecord[];
    count: number;
    page: number;
    pageSize: number;
    totalLoan: number;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    const activeUserKey = String(effectiveUser?.id || effectiveUser?.email || 'anon').trim().toLowerCase();
    const safePage = Math.max(1, Math.floor(Number(options?.page) || 1));
    const safePageSize = Math.max(1, Math.min(100, Math.floor(Number(options?.pageSize) || 25)));
    const cacheKey = `opb:mortgages:page:${activeUserKey}:${options?.branchId || 'all'}:${safePage}:${safePageSize}`;

    return cachedPbRequest(
      cacheKey,
      async () => {
        if (options?.forceRefresh) {
          missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
          clearCollectionMissing(OPB_MORTGAGES_COLLECTION);
        }

        let apiOk = false;
        let apiRows: OpbMortgageRecord[] = [];
        let apiTotal = 0;
        let apiTotalLoan = 0;

        const apiPromise = (async () => {
          try {
            const authHeaders = await buildOpbAuthHeaders(effectiveUser);
            const params = new URLSearchParams({
              page: String(safePage),
              limit: String(safePageSize),
            });
            if (options?.forceRefresh) params.set('sync', '1');
            const res = await fetch(`${OPB_MORTGAGES_API_BASE}?${params.toString()}`, {
              headers: authHeaders,
            });
            const ct = res.headers.get('content-type') || '';
            if (res.ok && ct.includes('application/json')) {
              const json = await res.json();
              if (json?.success && Array.isArray(json.data)) {
                apiOk = true;
                apiRows = json.data.map(normalizeOpbRecord);
                apiTotal = Number(json.total ?? apiRows.length) || 0;
                apiTotalLoan = Number(json.summary?.totalLoan ?? 0) || 0;
              }
            }
          } catch {
            // Optional local backend unavailable in static deployments
          }
        })();

        let pbItems: OpbMortgageRecord[] = [];
        let pbTotal = 0;

        const pbPromise = !missingOpbCollections.has(OPB_MORTGAGES_COLLECTION)
          ? safePbGetPage<any>(OPB_MORTGAGES_COLLECTION, safePage, safePageSize, {
              sort: '-created',
              skipCache: options?.forceRefresh,
            })
              .then((res) => {
                if (res.missingCollection) {
                  missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
                } else {
                  missingOpbCollections.delete(OPB_MORTGAGES_COLLECTION);
                  pbItems = (res.items || []).map(normalizeOpbRecord);
                  pbTotal = Number(res.totalItems || 0);
                }
              })
              .catch(() => undefined)
          : Promise.resolve();

        await Promise.all([apiPromise, pbPromise]);

        const byId = new Map<string, OpbMortgageRecord>();
        if (apiOk && apiRows.length > 0) {
          apiRows.forEach((item) => {
            if (item.id) byId.set(item.id, item);
          });
          if (safePage === 1) {
            pbItems.forEach((item) => {
              if (item.id && !byId.has(item.id)) byId.set(item.id, item);
            });
          }
        } else {
          pbItems.forEach((item) => {
            if (item.id) byId.set(item.id, item);
          });
          if (safePage === 1) {
            readLocalOpbMortgages().forEach((item) => {
              const norm = normalizeOpbRecord(item);
              if (norm.id && !byId.has(norm.id)) byId.set(norm.id, norm);
            });
          }
        }

        const pageRows = Array.from(byId.values()).slice(0, safePageSize);
        const totalCount = apiOk
          ? Math.max(apiTotal, pageRows.length)
          : Math.max(pbTotal, pageRows.length);
        const totalLoan =
          apiOk && apiTotalLoan > 0
            ? apiTotalLoan
            : pageRows.reduce(
                (sum, rec) => sum + (Number(rec.loan_amount ?? rec.facility_amount ?? 0) || 0),
                0
              );

        return {
          data: pageRows,
          count: totalCount,
          page: safePage,
          pageSize: safePageSize,
          totalLoan,
        };
      },
      12000,
      options?.forceRefresh
    );
  },

  async fetchOpbSummary(
    year: number = new Date().getFullYear(),
    userProfile?: any,
    options?: { branchId?: string; branchName?: string; forceRefresh?: boolean }
  ): Promise<{ bank_name: string; file_count: number; total_loan: number }> {
    const records = await this.fetchOpbMortgages(userProfile, options);
    const matching = records.filter((rec) => !rec.record_year || Number(rec.record_year) === year);
    const totalLoan = matching.reduce(
      (sum, rec) => sum + (Number(rec.loan_amount ?? rec.facility_amount ?? 0) || 0),
      0
    );
    return {
      bank_name: OPB_BANK_NAME,
      file_count: matching.length,
      total_loan: totalLoan,
    };
  },

  async fetchOpbMortgageById(id: string): Promise<OpbMortgageRecord | null> {
    if (!id) return null;
    if (isValidPbId(id) && !missingOpbCollections.has(OPB_MORTGAGES_COLLECTION)) {
      try {
        const rec = await pb.collection(OPB_MORTGAGES_COLLECTION).getOne(id);
        if (rec) return normalizeOpbRecord(rec);
      } catch (err: any) {
        if (isMissingCollectionError(err)) {
          missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
        }
      }
    }
    const local = readLocalOpbMortgages().find((item) => String(item.id) === String(id));
    return local ? normalizeOpbRecord(local) : null;
  },

  async insertOpbMortgage(
    payload: Record<string, any>,
    userProfile?: any
  ): Promise<{
    success: boolean;
    data?: OpbMortgageRecord;
    error?: string;
    cloudSaved?: boolean;
    localSaved?: boolean;
    cloudError?: string;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    const isGlobalAdmin = isUserAdmin(effectiveUser);
    const userFirmMeta = resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName);

    const rawBranchId = String(payload?.branch_id || payload?.branchId || '').trim();
    const rawBranchName = String(
      payload?.branch_name || payload?.branchName || payload?.firm_branch_station || ''
    ).trim();
    const targetBranchMeta =
      rawBranchId || rawBranchName
        ? resolveBranchMeta(rawBranchId || undefined, rawBranchName || undefined)
        : userFirmMeta;

    if (
      !isGlobalAdmin &&
      (rawBranchId || rawBranchName) &&
      !canUserModifyMortgage(effectiveUser, {
        branch_id: targetBranchMeta.id,
        branch_name: rawBranchName || targetBranchMeta.name,
        firm_branch_station: rawBranchName || targetBranchMeta.name,
      })
    ) {
      const msg = `Permission Denied: You can only add Opportunity Bank records for your assigned branch (${userFirmMeta.name}).`;
      showCleanMessage(msg, 'warning');
      return { success: false, error: msg };
    }

    const prepared: Record<string, any> = {
      ...payload,
      bank_name: OPB_BANK_NAME,
      client_bank_name: OPB_BANK_NAME,
      branch_id: isGlobalAdmin ? targetBranchMeta.id : userFirmMeta.id,
      branch_name: isGlobalAdmin
        ? rawBranchName || targetBranchMeta.name
        : effectiveUser?.branchName || userFirmMeta.name,
      record_year: Number(payload?.record_year) || new Date().getFullYear(),
      created_at: payload?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    let savedRecord: OpbMortgageRecord | null = null;
    let cloudSaved = false;
    let localSaved = false;
    let cloudError: string | undefined;

    // 1. Direct write to PocketBase `opb_mortgages`
    const pbRes = await safeOpbPbMutation('create', buildOpbPbPayload(prepared));
    if (pbRes.data?.id) {
      savedRecord = normalizeOpbRecord({ ...prepared, ...pbRes.data });
      cloudSaved = true;
    } else if (pbRes.error) {
      cloudError = pbRes.error.message;
    }

    const stableId =
      savedRecord?.id ||
      String(prepared.id || '') ||
      `opb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const serverBody = normalizeOpbRecord({
      ...prepared,
      ...(savedRecord || {}),
      id: stableId,
    });

    // 2. Persist to `/api/opb-mortgages` (`firm_database.json` -> `opb_mortgages` + server PB sync)
    try {
      const authHeaders = await buildOpbAuthHeaders(effectiveUser);
      const res = await fetch(OPB_MORTGAGES_API_BASE, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ ...serverBody, _clientCloudSaved: cloudSaved }),
      });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.data) {
        savedRecord =
          json.cloudSaved || !savedRecord ? normalizeOpbRecord(json.data) : savedRecord;
        localSaved = true;
        if (json.cloudSaved) {
          cloudSaved = true;
          cloudError = undefined;
        } else if (json.cloudError && !cloudError) {
          cloudError = json.cloudError;
        }
      } else if (res.status === 400 || res.status === 401 || res.status === 403) {
        return {
          success: false,
          error: json?.error || `Server rejected Opportunity Bank record (HTTP ${res.status}).`,
        };
      } else if (json?.error && !cloudError) {
        cloudError = json.error;
      }
    } catch {
      // Optional local server unavailable
    }

    if (cloudSaved || localSaved) {
      const finalRec = savedRecord || serverBody;
      upsertLocalOpbMortgage(finalRec);
      invalidateOpbMortgageCache();
      return {
        success: true,
        data: finalRec,
        cloudSaved,
        localSaved,
        cloudError: cloudSaved ? undefined : cloudError,
      };
    }

    return {
      success: false,
      error: cloudError || 'Failed to save Opportunity Bank mortgage record.',
    };
  },

  async updateOpbMortgage(
    id: string,
    updates: Record<string, any>,
    userProfile?: any,
    existingRecord?: any
  ): Promise<{
    success: boolean;
    data?: OpbMortgageRecord;
    error?: string;
    cloudSaved?: boolean;
    cloudError?: string;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    const cachedRecord =
      existingRecord || readLocalOpbMortgages().find((item) => String(item.id) === String(id));

    if (!isUserAdmin(effectiveUser)) {
      const userBranchName =
        effectiveUser?.branchName ||
        resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName).name ||
        'your station';
      if (cachedRecord && !canUserModifyMortgage(effectiveUser, cachedRecord)) {
        const msg = `View-Only Access: You can only edit Opportunity Bank records belonging to your assigned branch (${userBranchName}).`;
        showCleanMessage(msg, 'warning');
        return { success: false, error: msg };
      }
    }

    const merged = normalizeOpbRecord({
      ...(cachedRecord || {}),
      ...updates,
      id,
      bank_name: OPB_BANK_NAME,
      client_bank_name: OPB_BANK_NAME,
      updated_at: new Date().toISOString(),
    });

    let updatedRecord: OpbMortgageRecord | null = null;
    let cloudSaved = false;
    let cloudError: string | undefined;

    if (isValidPbId(id)) {
      const pbRes = await safeOpbPbMutation('update', buildOpbPbPayload(merged), id);
      if (pbRes.data?.id) {
        updatedRecord = normalizeOpbRecord({ ...merged, ...pbRes.data });
        cloudSaved = true;
      } else if (pbRes.error) {
        cloudError = pbRes.error.message;
      }
    }

    let localServerSaved = false;
    try {
      const authHeaders = await buildOpbAuthHeaders(effectiveUser);
      const res = await fetch(`${OPB_MORTGAGES_API_BASE}/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ ...merged, _clientCloudSaved: cloudSaved }),
      });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.data) {
        updatedRecord = updatedRecord || normalizeOpbRecord(json.data);
        localServerSaved = true;
        if (json.cloudSaved) {
          cloudSaved = true;
          cloudError = undefined;
        }
      } else if (res.status === 404) {
        const postRes = await fetch(OPB_MORTGAGES_API_BASE, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ ...merged, _clientCloudSaved: cloudSaved }),
        });
        if (postRes.ok) {
          const postJson = await postRes.json().catch(() => null);
          updatedRecord = updatedRecord || (postJson?.data ? normalizeOpbRecord(postJson.data) : merged);
          localServerSaved = true;
        }
      } else if (json?.error && !cloudSaved) {
        return { success: false, error: json.error };
      }
    } catch {
      // Optional local server unavailable
    }

    const finalRec = updatedRecord || merged;
    if (!cloudSaved && isValidPbId(id) && !localServerSaved) {
      return {
        success: false,
        error: cloudError || 'Failed to update Opportunity Bank mortgage record.',
      };
    }

    upsertLocalOpbMortgage(finalRec);
    invalidateOpbMortgageCache();
    return {
      success: true,
      data: finalRec,
      cloudSaved,
      cloudError: cloudSaved ? undefined : cloudError,
    };
  },

  async deleteOpbMortgage(
    id: string,
    userProfile?: any,
    existingRecord?: any
  ): Promise<boolean> {
    const effectiveUser = getEffectiveUser(userProfile);
    const targetRecord =
      existingRecord || readLocalOpbMortgages().find((item) => String(item.id) === String(id));

    if (!isUserAdmin(effectiveUser)) {
      const userBranchName =
        effectiveUser?.branchName ||
        resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName).name ||
        'your station';
      if (!targetRecord || !canUserModifyMortgage(effectiveUser, targetRecord)) {
        showCleanMessage(
          `View-Only Access: You can only delete Opportunity Bank records belonging to your assigned branch (${userBranchName}).`,
          'warning'
        );
        return false;
      }
    }

    if (isValidPbId(id) && !missingOpbCollections.has(OPB_MORTGAGES_COLLECTION)) {
      try {
        await pb.collection(OPB_MORTGAGES_COLLECTION).delete(id);
      } catch (err: any) {
        if (isMissingCollectionError(err)) {
          missingOpbCollections.add(OPB_MORTGAGES_COLLECTION);
        }
      }
    }

    deleteLocalOpbMortgage(id);
    invalidateOpbMortgageCache();

    try {
      const authHeaders = await buildOpbAuthHeaders(effectiveUser);
      await fetch(`${OPB_MORTGAGES_API_BASE}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
    } catch {
      // ignore offline server delete error
    }
    return true;
  },

  async importOpbMortgages(
    records: any[],
    onProgress?: (msg: string) => void,
    userProfile?: any,
    userPermissions?: any
  ): Promise<{
    success: boolean;
    count: number;
    totalAttempted?: number;
    error?: string;
    cloudSaved?: boolean;
    cloudSavedCount?: number;
    failedCount?: number;
    failedRows?: Array<{ rowIndex: number; clientName: string; error: string }>;
    cloudError?: string;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    if (!canUserImportMortgages(effectiveUser, userPermissions)) {
      const msg =
        'Permission Denied: Bulk Excel mortgage import requires a Super Admin role or explicit can_import_mortgages permission.';
      showCleanMessage(msg, 'warning');
      return { success: false, count: 0, error: msg };
    }
    if (!Array.isArray(records) || records.length === 0) {
      return { success: false, count: 0, error: 'No records provided for Opportunity Bank import.' };
    }

    const userBranchMeta = resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName);
    const batchPayloads: any[] = [];
    let directSavedCount = 0;
    let firstError: string | undefined;
    const directFailed: Array<{ rowIndex: number; clientName: string; error: string }> = [];

    for (let i = 0; i < records.length; i += 1) {
      const raw = records[i] || {};
      const rowIndex = Number(raw._rowIndex || i + 1);
      if (onProgress && i % 10 === 0) {
        onProgress(`Syncing Opportunity Bank row ${i + 1} of ${records.length} to opb_mortgages...`);
      }
      const prepared = {
        ...raw,
        bank_name: OPB_BANK_NAME,
        client_bank_name: OPB_BANK_NAME,
        branch_id: String(raw.branch_id || userBranchMeta.id).trim(),
        branch_name: String(raw.branch_name || raw.firm_branch_station || userBranchMeta.name).trim(),
        status: normalizeOpbStatus(raw.status, Boolean(raw.date_of_return)),
        record_year: Number(raw.record_year) || new Date().getFullYear(),
      };
      const pbRes = await safeOpbPbMutation('create', buildOpbPbPayload(prepared));
      if (pbRes.data?.id) {
        directSavedCount += 1;
        batchPayloads.push({
          ...normalizeOpbRecord({ ...prepared, ...pbRes.data }),
          _clientCloudSaved: true,
          _rowIndex: rowIndex,
        });
      } else {
        const errMsg = pbRes.error?.message || 'Failed to write row to opb_mortgages.';
        if (!firstError) firstError = errMsg;
        directFailed.push({
          rowIndex,
          clientName: String(raw.client_name || raw.borrower_name || `Row ${rowIndex}`),
          error: errMsg,
        });
        batchPayloads.push({
          ...prepared,
          _clientCloudSaved: false,
          _rowIndex: rowIndex,
        });
      }
    }

    if (onProgress) {
      onProgress(`Mirroring ${records.length} Opportunity Bank records to central server...`);
    }

    let serverOk = false;
    let serverSavedCount = 0;
    let serverErrors: Array<{ rowIndex: number; clientName: string; error: string }> = [];
    let persistedRecords: OpbMortgageRecord[] = batchPayloads
      .filter((r) => r._clientCloudSaved)
      .map(({ _clientCloudSaved, _rowIndex, ...clean }) => normalizeOpbRecord(clean));

    try {
      const authHeaders = await buildOpbAuthHeaders(effectiveUser);
      const res = await fetch(`${OPB_MORTGAGES_API_BASE}/batch`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ records: batchPayloads }),
      });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          return {
            success: false,
            count: 0,
            totalAttempted: records.length,
            error:
              json?.error ||
              'Forbidden: Bulk import requires a Super Admin role or explicit can_import_mortgages permission.',
          };
        }
        if (!firstError) firstError = json?.error || `Server sync failed (HTTP ${res.status})`;
      } else if (json) {
        serverOk = true;
        serverSavedCount = Number(json.pbSavedCount ?? 0);
        if (Array.isArray(json.pbErrors)) {
          serverErrors = json.pbErrors;
          if (!firstError && serverErrors[0]?.error) {
            firstError = serverErrors[0].error;
          }
        }
        if (Array.isArray(json.records)) {
          persistedRecords = json.records.map((r: any) => normalizeOpbRecord(r));
        }
      }
    } catch {
      // ignore offline server notice
    }

    const totalCloudSaved = Math.max(directSavedCount, serverSavedCount);
    const totalEffectiveSaved = totalCloudSaved > 0 ? totalCloudSaved : serverOk ? persistedRecords.length : 0;
    const failedRows = serverOk ? serverErrors : directFailed;
    const fullySaved = totalCloudSaved >= records.length && failedRows.length === 0;

    if (persistedRecords.length > 0) {
      upsertLocalOpbBatch(persistedRecords);
    }
    invalidateOpbMortgageCache();

    if (totalEffectiveSaved === 0) {
      const msg = firstError || 'Failed to save Opportunity Bank records to opb_mortgages.';
      return {
        success: false,
        count: 0,
        totalAttempted: records.length,
        cloudSaved: false,
        cloudSavedCount: 0,
        failedCount: failedRows.length || records.length,
        failedRows,
        cloudError: msg,
        error: msg,
      };
    }

    return {
      success: true,
      count: totalEffectiveSaved,
      totalAttempted: records.length,
      cloudSaved: fullySaved,
      cloudSavedCount: totalCloudSaved,
      failedCount: failedRows.length,
      failedRows,
      cloudError: fullySaved ? undefined : firstError,
    };
  },
};

export default OpbMortgageService;
