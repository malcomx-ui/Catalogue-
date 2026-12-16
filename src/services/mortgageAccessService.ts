import {
  pb,
  getPbAuthToken,
  escapePbFilterValue,
  isMissingCollectionError,
  invalidatePbCache,
} from '../lib/pocketbase';
import {
  getEffectiveUser,
  hasBuiltInMortgageViewAccess,
  isStrictSuperAdmin,
} from '../lib/supabase';

export const MORTGAGE_ACCESS_COLLECTION = 'mortgage_access_requests';
export const MORTGAGE_ACCESS_UPDATED_EVENT = 'mk_mortgage_access_updated';

export type MortgageAccessStatus = 'Pending' | 'Approved' | 'Rejected' | 'Revoked';

export interface MortgageAccessRequestRecord {
  id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  user_role: string;
  user_role_title: string;
  branch_id: string;
  branch_name: string;
  status: MortgageAccessStatus;
  reason: string;
  requested_at: string;
  reviewed_by_id?: string;
  reviewed_by_name?: string;
  reviewed_by_email?: string;
  reviewed_at?: string;
  review_notes?: string;
  created?: string;
  updated?: string;
}

const MEMORY_GRANT_TTL_MS = 30000;
const approvedGrantCache = new Map<string, { approved: boolean; request: MortgageAccessRequestRecord | null; expiresAt: number }>();

function getUserCacheKey(user?: any): string {
  const effective = getEffectiveUser(user);
  const id = String(effective?.id || effective?.userId || effective?.user_id || '').trim().toLowerCase();
  const email = String(effective?.email || '').trim().toLowerCase();
  return `${id}::${email}`;
}

async function buildAuthHeaders(userProfile?: any): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getPbAuthToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const effective = getEffectiveUser(userProfile);
  if (effective?.id) headers['x-user-id'] = String(effective.id);
  if (effective?.email) headers['x-user-email'] = String(effective.email);
  const roleVal = effective?.roleId || effective?.role;
  if (roleVal) headers['x-user-role'] = String(roleVal);
  if (effective?.branchId) headers['x-user-branch-id'] = String(effective.branchId);
  return headers;
}

export function normalizeMortgageAccessRequest(raw: any): MortgageAccessRequestRecord {
  const rawStatus = String(raw?.status || 'Pending').trim();
  const status: MortgageAccessStatus =
    rawStatus === 'Approved' || rawStatus === 'Rejected' || rawStatus === 'Revoked'
      ? rawStatus
      : 'Pending';

  return {
    id: String(raw?.id || ''),
    user_id: String(raw?.user_id || raw?.userId || '').trim(),
    user_name: String(raw?.user_name || raw?.userName || '').trim(),
    user_email: String(raw?.user_email || raw?.userEmail || '').trim().toLowerCase(),
    user_role: String(raw?.user_role || raw?.userRole || '').trim(),
    user_role_title: String(raw?.user_role_title || raw?.userRoleTitle || '').trim(),
    branch_id: String(raw?.branch_id || raw?.branchId || '').trim(),
    branch_name: String(raw?.branch_name || raw?.branchName || '').trim(),
    status,
    reason: String(raw?.reason || '').trim(),
    requested_at: String(raw?.requested_at || raw?.created || '').trim(),
    reviewed_by_id: String(raw?.reviewed_by_id || '').trim(),
    reviewed_by_name: String(raw?.reviewed_by_name || '').trim(),
    reviewed_by_email: String(raw?.reviewed_by_email || '').trim(),
    reviewed_at: String(raw?.reviewed_at || '').trim(),
    review_notes: String(raw?.review_notes || '').trim(),
    created: raw?.created ? String(raw.created) : undefined,
    updated: raw?.updated ? String(raw.updated) : undefined,
  };
}

export function invalidateMortgageAccessCache(): void {
  approvedGrantCache.clear();
  invalidatePbCache('mortgage_access');
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(MORTGAGE_ACCESS_UPDATED_EVENT));
  }
}

export function hasCachedMortgageViewAccess(userProfile?: any): boolean {
  const effective = getEffectiveUser(userProfile);
  if (!effective) return false;
  if (hasBuiltInMortgageViewAccess(effective)) return true;
  const key = getUserCacheKey(effective);
  const entry = approvedGrantCache.get(key);
  if (!entry) return false;
  return Boolean(entry.approved);
}

export const MortgageAccessService = {
  async checkMyAccess(
    userProfile?: any,
    forceRefresh = false
  ): Promise<{
    hasViewAccess: boolean;
    builtIn: boolean;
    latestRequest: MortgageAccessRequestRecord | null;
  }> {
    const effective = getEffectiveUser(userProfile);
    if (!effective) {
      return { hasViewAccess: false, builtIn: false, latestRequest: null };
    }
    if (hasBuiltInMortgageViewAccess(effective)) {
      return { hasViewAccess: true, builtIn: true, latestRequest: null };
    }

    const key = getUserCacheKey(effective);
    const cached = approvedGrantCache.get(key);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
      return {
        hasViewAccess: cached.approved,
        builtIn: false,
        latestRequest: cached.request,
      };
    }

    let resolvedRequest: MortgageAccessRequestRecord | null = null;
    let hasViewAccess = false;

    try {
      const headers = await buildAuthHeaders(effective);
      const res = await fetch('/api/mortgage-access-requests/me', { headers });
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const json = await res.json();
        hasViewAccess = Boolean(json?.hasViewAccess);
        resolvedRequest = json?.request ? normalizeMortgageAccessRequest(json.request) : null;
      }
    } catch {
      // Fall back to direct PocketBase lookup below
    }

    if (!resolvedRequest && pb.authStore.isValid) {
      try {
        const uid = String(effective.id || effective.userId || '').trim();
        const uemail = String(effective.email || '').trim().toLowerCase();
        const filterParts: string[] = [];
        if (uid) filterParts.push(`user_id="${escapePbFilterValue(uid)}"`);
        if (uemail) filterParts.push(`user_email="${escapePbFilterValue(uemail)}"`);
        if (filterParts.length > 0) {
          const items = await pb.collection(MORTGAGE_ACCESS_COLLECTION).getFullList({
            filter: `(${filterParts.join(' || ')})`,
            sort: '-created',
          });
          if (items.length > 0) {
            const normalized = items.map(normalizeMortgageAccessRequest);
            const approved = normalized.find((r) => r.status === 'Approved');
            resolvedRequest = approved || normalized[0];
            hasViewAccess = Boolean(approved);
          }
        }
      } catch (err: any) {
        if (!isMissingCollectionError(err)) {
          console.warn('[MortgageAccessService] PB self-check notice:', err?.message || err);
        }
      }
    }

    approvedGrantCache.set(key, {
      approved: hasViewAccess,
      request: resolvedRequest,
      expiresAt: Date.now() + MEMORY_GRANT_TTL_MS,
    });

    return {
      hasViewAccess,
      builtIn: false,
      latestRequest: resolvedRequest,
    };
  },

  async submitViewAccessRequest(
    userProfile?: any,
    reason?: string
  ): Promise<{
    success: boolean;
    data?: MortgageAccessRequestRecord;
    error?: string;
    alreadyApproved?: boolean;
  }> {
    const effective = getEffectiveUser(userProfile);
    if (!effective || (!effective.id && !effective.email)) {
      return { success: false, error: 'You must be signed in to request Mortgages view access.' };
    }
    if (hasBuiltInMortgageViewAccess(effective)) {
      return { success: true, alreadyApproved: true };
    }

    try {
      const headers = await buildAuthHeaders(effective);
      const res = await fetch('/api/mortgage-access-requests', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          reason: String(reason || '').trim(),
        }),
      });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.success && json?.data) {
        const record = normalizeMortgageAccessRequest(json.data);
        const key = getUserCacheKey(effective);
        approvedGrantCache.set(key, {
          approved: record.status === 'Approved',
          request: record,
          expiresAt: Date.now() + MEMORY_GRANT_TTL_MS,
        });
        invalidateMortgageAccessCache();
        return {
          success: true,
          data: record,
          alreadyApproved: record.status === 'Approved',
        };
      }
      return {
        success: false,
        error: json?.error || 'Could not submit mortgage view access request.',
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Unable to submit mortgage view access request right now.',
      };
    }
  },

  async listRequests(userProfile?: any): Promise<{
    success: boolean;
    data: MortgageAccessRequestRecord[];
    error?: string;
  }> {
    const effective = getEffectiveUser(userProfile);
    if (!isStrictSuperAdmin(effective)) {
      return { success: false, data: [], error: 'Super Admin authority required.' };
    }
    try {
      const headers = await buildAuthHeaders(effective);
      const res = await fetch('/api/mortgage-access-requests', { headers });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.success && Array.isArray(json.data)) {
        return {
          success: true,
          data: json.data.map(normalizeMortgageAccessRequest),
        };
      }
      return {
        success: false,
        data: [],
        error: json?.error || 'Failed to load mortgage view access requests.',
      };
    } catch (err: any) {
      return {
        success: false,
        data: [],
        error: err?.message || 'Failed to load mortgage view access requests.',
      };
    }
  },

  async reviewRequest(
    requestId: string,
    decision: 'Approved' | 'Rejected' | 'Revoked',
    userProfile?: any,
    reviewNotes?: string
  ): Promise<{
    success: boolean;
    data?: MortgageAccessRequestRecord;
    error?: string;
  }> {
    const effective = getEffectiveUser(userProfile);
    if (!isStrictSuperAdmin(effective)) {
      return { success: false, error: 'Only the Super Admin can approve, reject, or revoke access.' };
    }
    try {
      const headers = await buildAuthHeaders(effective);
      const res = await fetch(`/api/mortgage-access-requests/${encodeURIComponent(requestId)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          status: decision,
          review_notes: String(reviewNotes || '').trim(),
        }),
      });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.success && json?.data) {
        invalidateMortgageAccessCache();
        return {
          success: true,
          data: normalizeMortgageAccessRequest(json.data),
        };
      }
      return {
        success: false,
        error: json?.error || 'Failed to update mortgage access request.',
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Failed to update mortgage access request.',
      };
    }
  },

  async grantDirectViewAccess(
    targetUser: {
      id: string;
      name: string;
      email: string;
      role?: string;
      roleTitle?: string;
      branchId?: string;
      branchName?: string;
    },
    adminProfile?: any,
    notes?: string
  ): Promise<{
    success: boolean;
    data?: MortgageAccessRequestRecord;
    error?: string;
  }> {
    const effective = getEffectiveUser(adminProfile);
    if (!isStrictSuperAdmin(effective)) {
      return { success: false, error: 'Only the Super Admin can grant mortgage view access.' };
    }
    try {
      const headers = await buildAuthHeaders(effective);
      const res = await fetch('/api/mortgage-access-requests/grant', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          user_id: targetUser.id,
          user_name: targetUser.name,
          user_email: targetUser.email,
          user_role: targetUser.role || '',
          user_role_title: targetUser.roleTitle || '',
          branch_id: targetUser.branchId || '',
          branch_name: targetUser.branchName || '',
          review_notes: String(notes || 'Granted view-only access by Super Admin').trim(),
        }),
      });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.success && json?.data) {
        invalidateMortgageAccessCache();
        return {
          success: true,
          data: normalizeMortgageAccessRequest(json.data),
        };
      }
      return {
        success: false,
        error: json?.error || 'Failed to grant mortgage view access.',
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Failed to grant mortgage view access.',
      };
    }
  },
};
