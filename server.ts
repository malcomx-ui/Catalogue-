import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { createCasesRouter } from './src/server/postgresCases.ts';
import { createMailRouter, bootstrapMailCollections } from './src/server/mailRouter.ts';
import { calculateUgandaWorkingDays } from './src/utils/ugandaHolidays.ts';
import {
  computeDueBalance,
  deriveMortgagePaymentStatus,
  normalizePaymentHistory,
} from './src/utils/mortgagePayment.ts';
import type {
  MortgageFileLifecycleStatus,
  MortgageLifecycleEvent,
} from './src/utils/mortgageLifecycle.ts';
import {
  createLifecycleEventId,
  extractMortgageLifecycleState,
  matchesMortgageLifecycleFilter,
  normalizeMortgageLifecycleFilter,
  normalizeMortgageLifecycleStatus,
  sanitizeSettlementPayload,
} from './src/utils/mortgageLifecycle.ts';

const POCKETBASE_URL = (
  process.env.VITE_POCKETBASE_URL ||
  process.env.POCKETBASE_URL ||
  'https://pb.mkadvocates.ug'
).replace(/\/+$/, '');

function escapePbFilter(val: string): string {
  return String(val || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function extractBearerToken(req?: Request): string {
  const authHeader = String(req?.headers?.authorization || (req?.headers as any)?.['Authorization'] || '');
  const bearer = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (bearer) return bearer;

  const cookieHeader = String(req?.headers?.cookie || '');
  if (!cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key !== 'pb_auth' && key !== 'mk_pb_auth') continue;
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!rawVal) continue;
    try {
      const decoded = decodeURIComponent(rawVal);
      if (decoded.startsWith('{')) {
        const parsed = JSON.parse(decoded);
        if (typeof parsed?.token === 'string' && parsed.token.trim()) {
          return parsed.token.replace(/^Bearer\s+/i, '').trim();
        }
      } else {
        return decoded.replace(/^Bearer\s+/i, '').trim();
      }
    } catch {
      // ignore malformed auth cookie
    }
  }
  return '';
}

const knownMissingPbCollections = new Set<string>([
  'firm_announcements',
  'cash_requisitions',
  'audit_logs',
  'mortgages',
]);

let cachedPbSuperuserToken: { token: string; expiresAt: number } | null = null;

async function pbRequest<T = any>(
  apiPath: string,
  options: { method?: string; token?: string; body?: any; timeoutMs?: number } = {}
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 15000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), effectiveTimeoutMs);
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const normalizedToken =
      typeof options.token === 'string'
        ? options.token.replace(/^Bearer\s+/i, '').trim()
        : '';
    if (normalizedToken) {
      headers.Authorization = normalizedToken;
    }
    const res = await fetch(`${POCKETBASE_URL}${apiPath}`, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      if (
        res.status === 401 &&
        cachedPbSuperuserToken &&
        normalizedToken &&
        normalizedToken === cachedPbSuperuserToken.token
      ) {
        cachedPbSuperuserToken = null;
      }
      return {
        ok: false,
        status: res.status,
        data: json,
        error: json?.message || `Server request failed (HTTP ${res.status})`,
      };
    }
    return { ok: true, status: res.status, data: json };
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      data: null,
      error: isAbort
        ? `Central database request timed out after ${effectiveTimeoutMs}ms.`
        : err?.message || 'Unable to reach the authentication server.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function pbVerifyUserSession(
  token: string
): Promise<{ record: any; token: string } | null> {
  const cleanToken = String(token || '').replace(/^Bearer\s+/i, '').trim();
  if (!cleanToken) return null;
  const res = await pbRequest<any>('/api/collections/users/auth-refresh', {
    method: 'POST',
    token: cleanToken,
  });
  if (!res.ok || !res.data?.record) {
    return null;
  }
  const refreshedToken = String(res.data?.token || cleanToken)
    .replace(/^Bearer\s+/i, '')
    .trim();
  return {
    record: res.data.record,
    token: refreshedToken || cleanToken,
  };
}

async function pbVerifyUserToken(token: string): Promise<any | null> {
  const session = await pbVerifyUserSession(token);
  return session?.record || null;
}

async function getPbSuperuserToken(options?: { timeoutMs?: number }): Promise<string | null> {
  try {
    if (cachedPbSuperuserToken && cachedPbSuperuserToken.expiresAt > Date.now()) {
      return cachedPbSuperuserToken.token;
    }
    const adminEmail = String(
      process.env.POCKETBASE_ADMIN_EMAIL || process.env.PB_ADMIN_EMAIL || ''
    ).trim();
    const adminPassword = String(
      process.env.POCKETBASE_ADMIN_PASSWORD || process.env.PB_ADMIN_PASSWORD || ''
    ).trim();
    if (!adminEmail || !adminPassword) {
      return null;
    }

    // PocketBase v0.23+ uses /api/collections/_superusers/auth-with-password; older PB uses /api/admins/auth-with-password
    const endpoints = [
      '/api/collections/_superusers/auth-with-password',
      '/api/admins/auth-with-password',
    ];
    for (const endpoint of endpoints) {
      const res = await pbRequest<any>(endpoint, {
        method: 'POST',
        body: { identity: adminEmail, password: adminPassword },
        timeoutMs: options?.timeoutMs,
      });
      if (res.ok && res.data?.token) {
        cachedPbSuperuserToken = {
          token: String(res.data.token).replace(/^Bearer\s+/i, '').trim(),
          expiresAt: Date.now() + 10 * 60 * 1000,
        };
        return cachedPbSuperuserToken.token;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function formatServerPbError(res: { status: number; data: any; error?: string }, fallback: string): string {
  const rawMsg = String(res?.data?.message || res?.error || '').trim();
  const rawLower = rawMsg.toLowerCase();
  if (
    rawLower.includes('not verified') ||
    rawLower.includes('unverified') ||
    rawLower.includes('verify your email') ||
    rawLower.includes('email verification')
  ) {
    return 'Account is not verified. Please contact your administrator.';
  }
  if (res?.status === 400 && rawLower.includes('failed to authenticate')) {
    return 'Invalid email or password.';
  }
  const dataErrors = res?.data?.data;
  if (dataErrors && typeof dataErrors === 'object') {
    if (dataErrors.oldPassword) {
      const detailMsg = String(dataErrors.oldPassword?.message || '').trim().toLowerCase();
      if (detailMsg.includes('invalid') || detailMsg.includes('incorrect') || detailMsg.includes('wrong')) {
        return 'Current password is incorrect. Please check your current password and try again.';
      }
      return 'Current password is required to update this password. Enter the current password or contact a Super Administrator.';
    }
    const msgs = Object.entries(dataErrors)
      .map(([field, detail]: [string, any]) => {
        const msg = String(detail?.message || detail || '').trim();
        return msg ? `${field}: ${msg}` : '';
      })
      .filter(Boolean);
    if (msgs.length > 0) return msgs.join(' | ').replace(/\bPocketBase\b/gi, 'server');
  }
  return (rawMsg || fallback).replace(/\bPocketBase\b/gi, 'server');
}

const SERVER_OPTIONAL_USER_FIELDS = [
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

const SERVER_PLACEHOLDER_ROLE_VALUES = new Set([
  'n/a',
  'na',
  'n.a.',
  'none',
  'null',
  'undefined',
  '-',
  '--',
  '—',
  '–',
  'tbd',
  'unassigned',
  'unassigned role',
  'branch_staff',
  'branch-staff',
  'branch staff',
  'firm_staff',
  'firm-staff',
  'firm staff',
  'staff_member',
  'staff-member',
  'staff member',
]);

function isPlaceholderRoleValueServer(value?: any): boolean {
  const clean = String(value ?? '').trim().toLowerCase();
  if (!clean) return true;
  return SERVER_PLACEHOLDER_ROLE_VALUES.has(clean);
}

function sanitizeRoleValueServer(value?: any): string {
  const clean = String(value ?? '').trim();
  if (!clean || isPlaceholderRoleValueServer(clean)) return '';
  return clean;
}

function isOfficeBranchStationNameServer(value?: any): boolean {
  const clean = String(value ?? '').trim().toLowerCase();
  if (!clean) return false;
  if (clean.startsWith('br-')) return true;
  if (
    clean === 'unassigned' ||
    clean === 'unassigned station' ||
    clean === 'firm-wide' ||
    clean === 'all branches' ||
    clean.includes('regional office') ||
    clean.includes('head office') ||
    clean.endsWith(' office') ||
    clean.endsWith(' branch') ||
    clean.endsWith(' hq')
  ) {
    return true;
  }
  const branchTokens = ['kampala', 'head office', 'fort portal', 'mbarara', 'masaka', 'jinja', 'gulu', 'masindi'];
  return branchTokens.some(
    (tok) =>
      clean === tok ||
      clean === `${tok} office` ||
      clean === `${tok} branch` ||
      clean === `${tok} regional office` ||
      clean === `${tok} hq` ||
      clean === `${tok} central`
  );
}

function sanitizeDepartmentValueServer(value?: any): string {
  const clean = String(value ?? '').trim();
  if (!clean || isPlaceholderRoleValueServer(clean) || isOfficeBranchStationNameServer(clean)) {
    return '';
  }
  return clean;
}

async function pbWriteEmployeeWithFieldPruning(
  method: 'POST' | 'PATCH',
  endpoint: string,
  token: string,
  body: Record<string, any>
): Promise<{ ok: boolean; status: number; data: any | null; error?: string }> {
  let attemptBody: Record<string, any> = { ...body };
  const roleFallbackQueue = attemptBody.role
    ? getServerSchemaFallbackRoles(
        String(attemptBody.role || '').trim().toLowerCase(),
        String(attemptBody.role_title || '').trim().toLowerCase()
      )
    : [];
  let res = await pbRequest<any>(endpoint, { method, token, body: attemptBody });
  for (let attempt = 0; attempt < 10; attempt++) {
    if (res.ok || res.status !== 400 || !res.data?.data || typeof res.data.data !== 'object') {
      break;
    }
    const rejectedFields = Object.keys(res.data.data);
    if (rejectedFields.length === 0) break;
    let changed = false;
    const pruned = { ...attemptBody };
    rejectedFields.forEach((f) => {
      if (f === 'role' && roleFallbackQueue.length > 0) {
        pruned.role = roleFallbackQueue.shift();
        changed = true;
      } else if (!['full_name', 'first_name', 'last_name', 'email'].includes(f) && f in pruned) {
        delete pruned[f];
        changed = true;
      }
    });
    if (!changed) break;
    attemptBody = pruned;
    res = await pbRequest<any>(endpoint, { method, token, body: attemptBody });
  }
  return res;
}

function getServerSchemaFallbackRoles(roleVal: string, titleVal: string): string[] {
  const candidates: string[] = [];
  const push = (r: string) => {
    if (r && r !== roleVal && !candidates.includes(r)) candidates.push(r);
  };
  if (
    roleVal === 'super_admin' ||
    roleVal === 'superadmin' ||
    roleVal === 'system_admin' ||
    titleVal === 'super admin (it coordinator)' ||
    titleVal === 'super admin'
  ) {
    push('admin');
    push('partner');
    push('lawyer');
  } else if (roleVal === 'managing_partner' || titleVal === 'managing partner') {
    push('partner');
    push('admin');
    push('lawyer');
  } else if (
    roleVal === 'administration_finance' ||
    roleVal === 'finance_admin' ||
    roleVal === 'finance-admin' ||
    roleVal === 'finance_administration' ||
    roleVal === 'finance-administration' ||
    titleVal === 'administration & finance' ||
    titleVal === 'finance & administration' ||
    titleVal === 'finance_administration' ||
    titleVal === 'finance_admin'
  ) {
    push('finance_admin');
    push('administration_finance');
    push('admin_finance_assistant');
    push('admin');
    push('lawyer');
  } else if (roleVal === 'finance_assistant' || titleVal === 'finance assistant') {
    push('admin_finance_assistant');
    push('lawyer');
  } else if (roleVal === 'branch_admin' || titleVal === 'branch administrator') {
    push('admin');
    push('lawyer');
  } else if (roleVal === 'admin') {
    push('branch_admin');
    push('lawyer');
  } else if (roleVal === 'lawyer' || roleVal === 'advocate') {
    push('lawyer');
    push('advocate');
    push('staff');
    push('user');
  } else if (
    roleVal === 'admin_finance_assistant' ||
    roleVal === 'team_lead' ||
    roleVal === 'clerk' ||
    roleVal === 'partner' ||
    roleVal.startsWith('role-custom-')
  ) {
    push('lawyer');
    push('staff');
  } else if (roleVal) {
    push('lawyer');
    push('staff');
  }
  return candidates;
}

function mergeAuthoritativeUserPatchResult(
  savedData: any,
  payload: Record<string, any>
): any {
  if (!savedData || typeof savedData !== 'object') return savedData;
  return {
    ...savedData,
    ...(payload.role !== undefined ? { role: payload.role } : {}),
    ...(payload.role_id !== undefined ? { role_id: payload.role_id } : {}),
    ...(payload.role_title !== undefined ? { role_title: payload.role_title } : {}),
    ...(payload.job_title !== undefined ? { job_title: payload.job_title } : {}),
    ...(payload.is_super_admin !== undefined ? { is_super_admin: payload.is_super_admin } : {}),
    ...(payload.is_branch_admin !== undefined ? { is_branch_admin: payload.is_branch_admin } : {}),
    ...(payload.is_suspended !== undefined ? { is_suspended: payload.is_suspended } : {}),
    ...(payload.suspended_reason !== undefined ? { suspended_reason: payload.suspended_reason } : {}),
    ...(payload.can_approve_leave !== undefined ? { can_approve_leave: Boolean(payload.can_approve_leave) } : {}),
    ...(payload.is_level1_approver !== undefined ? { is_level1_approver: Boolean(payload.is_level1_approver) } : {}),
    ...(payload.is_level2_approver !== undefined ? { is_level2_approver: Boolean(payload.is_level2_approver) } : {}),
    ...(payload.is_final_approver !== undefined ? { is_final_approver: Boolean(payload.is_final_approver) } : {}),
  };
}

async function pbPatchUserWithFallback(
  userId: string,
  token: string,
  payload: Record<string, any>
): Promise<{ ok: boolean; status: number; data: any | null; error?: string }> {
  const pathUrl = `/api/collections/users/records/${encodeURIComponent(userId)}`;
  let attemptBody: Record<string, any> = { ...payload };
  let res = await pbRequest<any>(pathUrl, {
    method: 'PATCH',
    token,
    body: attemptBody,
  });
  if (res.ok) {
    return { ...res, data: mergeAuthoritativeUserPatchResult(res.data, payload) };
  }
  if (res.status !== 400) {
    return res;
  }

  const initialDataErrors = res.data?.data || {};
  const hasPasswordOrEmailErr = Boolean(
    initialDataErrors?.oldPassword ||
      initialDataErrors?.password ||
      initialDataErrors?.passwordConfirm ||
      initialDataErrors?.email
  );
  const nonAuthKeys = Object.keys(initialDataErrors).filter(
    (k) => !['oldPassword', 'password', 'passwordConfirm', 'email'].includes(k)
  );
  if (hasPasswordOrEmailErr && nonAuthKeys.length === 0) {
    return res;
  }

  const roleVal = String(payload?.role || '').trim().toLowerCase();
  const titleVal = String(payload?.role_title || '').trim().toLowerCase();
  const roleFallbackQueue = getServerSchemaFallbackRoles(roleVal, titleVal);
  const isAdminFinanceTarget =
    roleFallbackQueue.includes('finance_admin') || roleVal === 'finance_admin';
  let triedAdminFinanceTitle = false;

  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (res.ok || res.status !== 400) break;
    const dataErrors = res.data?.data && typeof res.data.data === 'object' ? res.data.data : {};
    const errKeys = Object.keys(dataErrors);
    const nextBody: Record<string, any> = { ...attemptBody };
    let changed = false;

    if (errKeys.length === 0) {
      if (roleFallbackQueue.length > 0) {
        nextBody.role = roleFallbackQueue.shift();
        changed = true;
      } else {
        for (const field of SERVER_OPTIONAL_USER_FIELDS) {
          if (field in nextBody) {
            delete nextBody[field];
            changed = true;
          }
        }
        if (!changed && 'role' in nextBody) {
          delete nextBody.role;
          changed = true;
        }
      }
    } else {
      for (const key of errKeys) {
        if (['oldPassword', 'password', 'passwordConfirm', 'email'].includes(key)) {
          continue;
        }
        if (key === 'role') {
          if (roleFallbackQueue.length > 0) {
            nextBody.role = roleFallbackQueue.shift();
            if (roleVal === 'managing_partner' || titleVal === 'managing partner') {
              nextBody.is_super_admin = false;
            }
            changed = true;
          } else if ('role' in nextBody) {
            delete nextBody.role;
            changed = true;
          }
        } else if (key === 'role_title' && isAdminFinanceTarget && !triedAdminFinanceTitle) {
          nextBody.role_title = 'finance_administration';
          triedAdminFinanceTitle = true;
          changed = true;
        } else if (key in nextBody) {
          delete nextBody[key];
          changed = true;
        }
      }
    }

    if (!changed) break;
    attemptBody = nextBody;
    res = await pbRequest<any>(pathUrl, {
      method: 'PATCH',
      token,
      body: attemptBody,
    });
    if (res.ok) {
      return { ...res, data: mergeAuthoritativeUserPatchResult(res.data, payload) };
    }
  }

  return res;
}

async function pbListCollectionWithMeta<T = any>(
  collection: string,
  token?: string,
  queryParams: Record<string, string> = {}
): Promise<{ items: T[]; ok: boolean; status: number }> {
  if (knownMissingPbCollections.has(collection)) return { items: [], ok: false, status: 404 };
  const perPage = Math.min(500, Math.max(1, Number(queryParams.perPage || 200) || 200));
  const items: T[] = [];
  let page = 1;
  let totalPages = 1;
  let effectiveParams: Record<string, string> = { ...queryParams };
  let lastStatus = 200;
  let fetchedOk = false;
  while (page <= totalPages && page <= 100) {
    const qs = new URLSearchParams({
      ...effectiveParams,
      page: String(page),
      perPage: String(perPage),
    }).toString();
    let res = await pbRequest<{ items?: T[]; totalPages?: number }>(
      `/api/collections/${encodeURIComponent(collection)}/records?${qs}`,
      { token }
    );
    if (!res.ok && res.status === 400 && page === 1) {
      if (effectiveParams.sort !== undefined) {
        const { sort: _ignoredSort, ...withoutSort } = effectiveParams;
        effectiveParams = withoutSort;
        const retryQs = new URLSearchParams({
          ...effectiveParams,
          page: String(page),
          perPage: String(perPage),
        }).toString();
        res = await pbRequest<{ items?: T[]; totalPages?: number }>(
          `/api/collections/${encodeURIComponent(collection)}/records?${retryQs}`,
          { token }
        );
      }
      if (!res.ok && res.status === 400 && effectiveParams.filter !== undefined) {
        const { filter: _ignoredFilter, ...withoutFilter } = effectiveParams;
        effectiveParams = withoutFilter;
        const retryQs2 = new URLSearchParams({
          ...effectiveParams,
          page: String(page),
          perPage: String(perPage),
        }).toString();
        res = await pbRequest<{ items?: T[]; totalPages?: number }>(
          `/api/collections/${encodeURIComponent(collection)}/records?${retryQs2}`,
          { token }
        );
      }
    }
    lastStatus = res.status;
    if (!res.ok) {
      fetchedOk = false;
      if (res.status === 404 || String(res.error || '').toLowerCase().includes('missing collection context')) {
        knownMissingPbCollections.add(collection);
      }
      break;
    }
    fetchedOk = true;
    if (!Array.isArray(res.data?.items)) break;
    items.push(...res.data.items);
    totalPages = Number(res.data?.totalPages) || 0;
    const totalItems = Number((res.data as any)?.totalItems) || 0;
    const effectivePerPage = Math.max(1, Number((res.data as any)?.perPage) || perPage);
    if (res.data.items.length === 0) break;
    if (totalPages > 0) {
      if (page >= totalPages) break;
    } else if (totalItems > 0) {
      if (items.length >= totalItems) break;
    } else if (res.data.items.length < effectivePerPage) {
      break;
    }
    page += 1;
  }
  return { items, ok: fetchedOk, status: lastStatus };
}

async function pbListCollection<T = any>(
  collection: string,
  token?: string,
  queryParams: Record<string, string> = {}
): Promise<T[]> {
  const res = await pbListCollectionWithMeta<T>(collection, token, queryParams);
  return res.items;
}

async function pbProbeCollectionWatermark(
  collection: string,
  token?: string
): Promise<{ ok: boolean; totalItems: number; latestId: string; latestUpdated: string; watermark: string }> {
  if (!token || knownMissingPbCollections.has(collection)) {
    return { ok: false, totalItems: 0, latestId: '', latestUpdated: '', watermark: '' };
  }
  const qs = new URLSearchParams({
    page: '1',
    perPage: '1',
    sort: '-updated',
    fields: 'id,updated',
  }).toString();
  const res = await pbRequest<{ items?: any[]; totalItems?: number }>(
    `/api/collections/${encodeURIComponent(collection)}/records?${qs}`,
    { token }
  );
  if (!res.ok) {
    return { ok: false, totalItems: 0, latestId: '', latestUpdated: '', watermark: '' };
  }
  const totalItems = Number(res.data?.totalItems || 0);
  const top = Array.isArray(res.data?.items) ? res.data.items[0] : null;
  const latestId = String(top?.id || '');
  const latestUpdated = String(top?.updated || '');
  return {
    ok: true,
    totalItems,
    latestId,
    latestUpdated,
    watermark: `${totalItems}:${latestId}:${latestUpdated}`,
  };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

function resolveServerPort(): number {
  const portArgIndex = process.argv.indexOf('--port');
  if (portArgIndex !== -1 && process.argv[portArgIndex + 1]) {
    const val = Number(process.argv[portArgIndex + 1]);
    if (Number.isFinite(val) && val > 0) return val;
  }
  if (process.env.NODE_ENV === 'development' && !process.env.K_SERVICE) {
    return 3000;
  }
  const envPort = Number(process.env.PORT);
  return Number.isFinite(envPort) && envPort > 0 ? envPort : 3000;
}

const PORT = resolveServerPort();

function resolveWritableDbDir(): string {
  const primaryDir = path.resolve(__dirname, 'server_data');
  try {
    if (!fs.existsSync(primaryDir)) {
      fs.mkdirSync(primaryDir, { recursive: true });
    }
    return primaryDir;
  } catch {
    const fallbackDir = path.resolve(os.tmpdir(), 'mk_server_data');
    try {
      if (!fs.existsSync(fallbackDir)) {
        fs.mkdirSync(fallbackDir, { recursive: true });
      }
    } catch {
      // Fail-soft: proceed with in-memory defaults if filesystem is read-only
    }
    return fallbackDir;
  }
}

const DB_DIR = resolveWritableDbDir();
const DB_FILE = path.resolve(DB_DIR, 'firm_database.json');

// Initial Clean Database structure (Zero demo records for client file safety)
const DEFAULT_DATABASE = {
  version: '2.0',
  lastUpdated: new Date().toISOString(),
  cases: [] as any[],
  hearings: [] as any[],
  documents: [] as any[],
  mortgages: [] as any[],
  ftb_mortgages: [] as any[],
  opb_mortgages: [] as any[],
  mortgage_access_requests: [] as any[],
  requisitions: [] as any[],
  loginSessions: [] as any[],
  deletedUsers: [] as Array<{ id?: string; email?: string; deletedAt: string }>,
  branches: [
    {
      id: 'kla-hq',
      name: 'Kampala Central (Head Office)',
      city: 'Kampala',
      address: 'Millennium Plaza, 2nd Floor, Plot 69 Spring Road, Bugolobi',
      isHeadquarters: true,
      teamLead: '',
      officeAdmin: '',
      clerk: '',
      lawyersCount: 0,
      leadAdvocate: '',
      activeAdvocates: 0,
      phone: '+256 414 250 890',
      caseCount: 0,
      syncStatus: 'synced',
      lastSyncTime: 'Just now',
      latencyMs: 14,
      staff: [],
    },
    {
      id: 'ftp-reg',
      name: 'Fort Portal Regional Office',
      city: 'Fort Portal',
      address: 'Plot 12 Lugard Road, Rwenzori Commercial Chambers',
      isHeadquarters: false,
      teamLead: '',
      officeAdmin: '',
      clerk: '',
      lawyersCount: 0,
      leadAdvocate: '',
      activeAdvocates: 0,
      phone: '+256 483 422 150',
      caseCount: 0,
      syncStatus: 'synced',
      lastSyncTime: 'Just now',
      latencyMs: 28,
      staff: [],
    },
    {
      id: 'mbr-reg',
      name: 'Mbarara Regional Office',
      city: 'Mbarara',
      address: 'Plot 4 High Street, Ankole Kingdom Plaza',
      isHeadquarters: false,
      teamLead: '',
      officeAdmin: '',
      clerk: '',
      lawyersCount: 0,
      leadAdvocate: '',
      activeAdvocates: 0,
      phone: '+256 485 420 310',
      caseCount: 0,
      syncStatus: 'synced',
      lastSyncTime: 'Just now',
      latencyMs: 32,
      staff: [],
    },
    {
      id: 'msk-reg',
      name: 'Masaka Regional Office',
      city: 'Masaka',
      address: 'Plot 24 Elgin Road, Greater Masaka Arcade',
      isHeadquarters: false,
      teamLead: '',
      officeAdmin: '',
      clerk: '',
      lawyersCount: 0,
      leadAdvocate: '',
      activeAdvocates: 0,
      phone: '+256 481 421 990',
      caseCount: 0,
      syncStatus: 'synced',
      lastSyncTime: 'Just now',
      latencyMs: 25,
      staff: [],
    },
    {
      id: 'jnj-reg',
      name: 'Jinja Regional Office',
      city: 'Jinja',
      address: 'Plot 32 Main Street, Nile Crescent Building',
      isHeadquarters: false,
      teamLead: '',
      officeAdmin: '',
      clerk: '',
      lawyersCount: 0,
      leadAdvocate: '',
      activeAdvocates: 0,
      phone: '+256 434 120 750',
      caseCount: 0,
      syncStatus: 'synced',
      lastSyncTime: 'Just now',
      latencyMs: 22,
      staff: [],
    },
    {
      id: 'glu-reg',
      name: 'Gulu Regional Office',
      city: 'Gulu',
      address: 'Plot 18 Awere Road, Northern Circuit Towers',
      isHeadquarters: false,
      teamLead: '',
      officeAdmin: '',
      clerk: '',
      lawyersCount: 0,
      leadAdvocate: '',
      activeAdvocates: 0,
      phone: '+256 471 432 890',
      caseCount: 0,
      syncStatus: 'synced',
      lastSyncTime: 'Just now',
      latencyMs: 44,
      staff: [],
    },
    {
      id: 'msn-reg',
      name: 'Masindi Regional Office',
      city: 'Masindi',
      address: 'Plot 8 Commercial Street, Bunyoro Commercial Chambers',
      isHeadquarters: false,
      teamLead: '',
      officeAdmin: '',
      clerk: '',
      lawyersCount: 0,
      leadAdvocate: '',
      activeAdvocates: 0,
      phone: '+256 465 420 180',
      caseCount: 0,
      syncStatus: 'synced',
      lastSyncTime: 'Just now',
      latencyMs: 38,
      staff: [],
    },
  ],
  users: [
    {
      id: '27i649fciva2z1f',
      name: 'Sserunjogi Steven',
      email: 'infosightug@gmail.com',
      role: 'super_admin',
      roleId: 'role-super-admin',
      roleTitle: 'Super Admin (IT Coordinator)',
      branchId: 'kla-hq',
      branchName: 'Kampala Central (Head Office)',
      isSuperAdmin: true,
      isBranchAdmin: false,
      can_import_mortgages: true,
      canImportMortgages: true,
      isSuspended: false,
      suspendedReason: '',
      password: 'Admin@2026',
      temporaryPassword: '',
      mustChangePassword: false,
      advocateRollNo: '',
    },
  ] as Array<{
    id: string;
    name: string;
    email: string;
    role: string;
    roleId: string;
    roleTitle: string;
    branchId: string;
    branchName: string;
    isSuperAdmin: boolean;
    isBranchAdmin: boolean;
    can_import_mortgages?: boolean;
    canImportMortgages?: boolean;
    isSuspended?: boolean;
    suspendedReason?: string;
    password?: string;
    temporaryPassword?: string;
    mustChangePassword?: boolean;
    advocateRollNo?: string;
  }>,
  roles: [
    {
      id: 'role-super-admin',
      name: 'Super Admin (IT Coordinator)',
      description: 'Technical Super Admin (IT Coordinator): full access to update system, add branches, add/suspend/delete users, create custom roles, and exclusively perform bulk import/export.',
      isSuperAdmin: true,
      isSystem: true,
      badgeColor: 'bg-purple-100 text-purple-800 border-purple-200',
      permissions: {
        canViewAllBranches: true,
        canCreateCases: true,
        canEditCases: true,
        canDeleteCases: true,
        canBulkImport: true,
        can_import_mortgages: true,
        canBulkExport: true,
        canPrintCauseList: true,
        canScheduleHearings: true,
        canRecordOutcomes: true,
        canLogFileMovement: true,
        canManageDocuments: true,
        canViewFinancials: true,
        canManageRoles: true,
        canManageUsers: true,
        canManageBranches: true,
      },
    },
    {
      id: 'role-managing-partner',
      name: 'Managing Partner',
      description: 'Managing Partner executive oversight: firm-wide visibility across all offices, case notes & list exports, litigation & analytics governance, HR oversight, and requisition CC & executive approvals.',
      isSuperAdmin: false,
      isSystem: true,
      badgeColor: 'bg-amber-100 text-amber-900 border-amber-300',
      permissions: {
        canViewAllBranches: true,
        canCreateCases: false,
        canEditCases: false,
        canDeleteCases: false,
        canBulkImport: false,
        can_import_mortgages: false,
        canBulkExport: true,
        canPrintCauseList: true,
        canScheduleHearings: false,
        canRecordOutcomes: false,
        canLogFileMovement: false,
        canManageDocuments: false,
        canViewFinancials: true,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
      },
    },
    {
      id: 'role-admin',
      name: 'Branch Administrator',
      description: 'Branch administrative custody: authorized to print daily cause sheets, manage physical file registries, verify intake, and coordinate branch operations.',
      isSuperAdmin: false,
      isSystem: true,
      badgeColor: 'bg-indigo-100 text-indigo-800 border-indigo-200',
      permissions: {
        canViewAllBranches: false,
        canCreateCases: true,
        canEditCases: true,
        canDeleteCases: false,
        canBulkImport: false,
        can_import_mortgages: false,
        canBulkExport: false,
        canPrintCauseList: true,
        canScheduleHearings: true,
        canRecordOutcomes: true,
        canLogFileMovement: true,
        canManageDocuments: true,
        canViewFinancials: false,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
      },
    },
    {
      id: 'role-administration-finance',
      name: 'Administration & Finance',
      description: 'Firm-wide Administration & Finance: overall firm administrator for Finance and HR across all 7 branches (Kampala, Fort Portal, Mbarara, Masindi, Masaka, Gulu, Jinja), including Employee Directory, Leave Management, eRequisition, and Finance Approvals.',
      isSuperAdmin: false,
      isSystem: true,
      badgeColor: 'bg-teal-100 text-teal-800 border-teal-200',
      permissions: {
        canViewAllBranches: true,
        canCreateCases: true,
        canEditCases: true,
        canDeleteCases: true,
        canBulkImport: false,
        can_import_mortgages: false,
        canBulkExport: false,
        canPrintCauseList: true,
        canScheduleHearings: true,
        canRecordOutcomes: true,
        canLogFileMovement: true,
        canManageDocuments: true,
        canViewFinancials: true,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
      },
    },
    {
      id: 'role-admin-finance-assistant',
      name: 'Admin & Finance Assistant',
      description: 'Firm-wide read visibility across all branches with full create, edit, and delete authority strictly within their assigned branch station.',
      isSuperAdmin: false,
      isSystem: true,
      badgeColor: 'bg-teal-100 text-teal-800 border-teal-200',
      permissions: {
        canViewAllBranches: true,
        canCreateCases: true,
        canEditCases: true,
        canDeleteCases: true,
        canBulkImport: false,
        can_import_mortgages: false,
        canBulkExport: false,
        canPrintCauseList: true,
        canScheduleHearings: true,
        canRecordOutcomes: true,
        canLogFileMovement: true,
        canManageDocuments: true,
        canViewFinancials: true,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
      },
    },
    {
      id: 'role-team-lead',
      name: 'Regional Team Lead',
      description: 'Supervises branch advocates, reviews pleadings, conducts high-value trials, and assigns regional litigation briefs.',
      isSuperAdmin: false,
      isSystem: true,
      badgeColor: 'bg-blue-100 text-blue-800 border-blue-200',
      permissions: {
        canViewAllBranches: true,
        canCreateCases: true,
        canEditCases: true,
        canDeleteCases: true,
        canBulkImport: false,
        can_import_mortgages: false,
        canBulkExport: false,
        canPrintCauseList: true,
        canScheduleHearings: true,
        canRecordOutcomes: true,
        canLogFileMovement: true,
        canManageDocuments: true,
        canViewFinancials: true,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
      },
    },
    {
      id: 'role-finance-assistant',
      name: 'Finance Assistant',
      description: 'Firm-wide Finance Assistant attachable to any branch station: firm-wide requisition/finance approval access, financial report of approved requisitions and amounts disbursed, firm-wide statistics without individual case details, and conditional HR Management access when Admin & Finance Assistant is on leave.',
      isSuperAdmin: false,
      isSystem: true,
      badgeColor: 'bg-cyan-100 text-cyan-800 border-cyan-200',
      permissions: {
        canViewAllBranches: true,
        canCreateCases: false,
        canEditCases: false,
        canDeleteCases: false,
        canBulkImport: false,
        can_import_mortgages: false,
        canBulkExport: false,
        canPrintCauseList: false,
        canScheduleHearings: false,
        canRecordOutcomes: false,
        canLogFileMovement: false,
        canManageDocuments: false,
        canViewFinancials: true,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
      },
    },
    {
      id: 'role-advocate',
      name: 'Litigation Advocate',
      description: 'Enters daily case notes, registers court appearances, drafts pleadings, and attends scheduled division hearings.',
      isSuperAdmin: false,
      isSystem: true,
      badgeColor: 'bg-emerald-100 text-emerald-800 border-emerald-200',
      permissions: {
        canViewAllBranches: false,
        canCreateCases: true,
        canEditCases: true,
        canDeleteCases: false,
        canBulkImport: false,
        can_import_mortgages: false,
        canBulkExport: false,
        canPrintCauseList: false,
        canScheduleHearings: true,
        canRecordOutcomes: true,
        canLogFileMovement: true,
        canManageDocuments: true,
        canViewFinancials: false,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
      },
    },
    {
      id: 'role-clerk',
      name: 'Court & Registry Clerk',
      description: 'Manages physical file custody, logs cabinet movements, delivers court pleadings, and registers cause diary fixtures.',
      isSuperAdmin: false,
      isSystem: true,
      badgeColor: 'bg-slate-100 text-slate-800 border-slate-200',
      permissions: {
        canViewAllBranches: false,
        canCreateCases: false,
        canEditCases: false,
        canDeleteCases: false,
        canBulkImport: false,
        can_import_mortgages: false,
        canBulkExport: false,
        canPrintCauseList: true,
        canScheduleHearings: false,
        canRecordOutcomes: false,
        canLogFileMovement: true,
        canManageDocuments: true,
        canViewFinancials: false,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
      },
    },
  ],
  employees: [] as any[],
  leaveRequests: [] as any[],
  announcements: [] as any[],
  systemSettings: null as any,
};

// Initialize file if not present (fail-soft so read-only containers never crash startup)
try {
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(DEFAULT_DATABASE, null, 2), 'utf-8');
  }
} catch (err) {
  console.warn('[MK Central Core] Initial database file write skipped:', (err as Error)?.message || err);
}

function readDatabase(): typeof DEFAULT_DATABASE {
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      const parsedRoles = Array.isArray(parsed.roles) && parsed.roles.length > 0 ? parsed.roles : DEFAULT_DATABASE.roles;
      const mergedRoles = parsedRoles.map((r: any) => {
        const sysRole = DEFAULT_DATABASE.roles.find((d) => d.id === r?.id);
        if (!sysRole) return r;
        if (sysRole.id === 'role-admin') {
          return {
            ...r,
            ...sysRole,
            isSuperAdmin: false,
            isSystem: true,
            permissions: {
              ...sysRole.permissions,
              ...(r.permissions || {}),
              canViewAllBranches: false,
              canBulkImport: false,
              can_import_mortgages: false,
              canBulkExport: false,
              canManageRoles: false,
              canManageUsers: false,
              canManageBranches: false,
            },
          };
        }
        return {
          ...r,
          ...sysRole,
          isSystem: true,
          permissions: {
            ...sysRole.permissions,
            ...(r.permissions || {}),
          },
        };
      });
      DEFAULT_DATABASE.roles.forEach((sysRole) => {
        if (!mergedRoles.some((r: any) => r.id === sysRole.id)) {
          mergedRoles.push(sysRole);
        }
      });

      const parsedBranches = Array.isArray(parsed.branches) && parsed.branches.length > 0 ? parsed.branches : DEFAULT_DATABASE.branches;
      const mergedBranches = [...parsedBranches];
      const existingBranchIds = new Set(
        mergedBranches.map((b: any) => String(b?.id || '').trim().toLowerCase()).filter(Boolean)
      );
      const existingBranchNames = new Set(
        mergedBranches.map((b: any) => String(b?.name || '').trim().toLowerCase()).filter(Boolean)
      );
      DEFAULT_DATABASE.branches.forEach((canonBranch: any) => {
        const cid = String(canonBranch?.id || '').trim().toLowerCase();
        const cname = String(canonBranch?.name || '').trim().toLowerCase();
        if (!existingBranchIds.has(cid) && !existingBranchNames.has(cname)) {
          mergedBranches.push(canonBranch);
          existingBranchIds.add(cid);
          existingBranchNames.add(cname);
        }
      });

      return {
        ...DEFAULT_DATABASE,
        ...parsed,
        cases: Array.isArray(parsed.cases) ? parsed.cases : [],
        hearings: Array.isArray(parsed.hearings) ? parsed.hearings : [],
        documents: Array.isArray(parsed.documents) ? parsed.documents : [],
        mortgages: Array.isArray(parsed.mortgages) ? parsed.mortgages : [],
        ftb_mortgages: Array.isArray(parsed.ftb_mortgages) ? parsed.ftb_mortgages : [],
        opb_mortgages: Array.isArray(parsed.opb_mortgages) ? parsed.opb_mortgages : [],
        mortgage_access_requests: Array.isArray(parsed.mortgage_access_requests)
          ? parsed.mortgage_access_requests
          : [],
        requisitions: Array.isArray(parsed.requisitions) ? parsed.requisitions : [],
        loginSessions: Array.isArray(parsed.loginSessions) ? parsed.loginSessions : [],
        deletedUsers: Array.isArray(parsed.deletedUsers) ? parsed.deletedUsers : [],
        employees: Array.isArray(parsed.employees) ? parsed.employees : [],
        leaveRequests: Array.isArray(parsed.leaveRequests) ? parsed.leaveRequests : [],
        announcements: Array.isArray(parsed.announcements) ? parsed.announcements : [],
        branches: mergedBranches,
        users: Array.isArray(parsed.users) && parsed.users.length > 0 ? parsed.users : DEFAULT_DATABASE.users,
        roles: mergedRoles,
        systemSettings: parsed.systemSettings || null,
      };
    }
  } catch (err) {
    console.error('Failed reading database file:', err);
  }
  return DEFAULT_DATABASE;
}

function writeDatabase(data: any): boolean {
  try {
    const tempFile = `${DB_FILE}.tmp`;
    const payload = {
      ...data,
      lastUpdated: new Date().toISOString(),
    };
    fs.writeFileSync(tempFile, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tempFile, DB_FILE);
    return true;
  } catch (err) {
    console.error('Failed writing database file:', err);
    return false;
  }
}

function sanitizeUserRecordForClient(user: any): any {
  if (!user || typeof user !== 'object') return user;
  const { password: _pw, temporaryPassword: _tpw, tempPassword: _tp, ...safe } = user;
  return safe;
}

function isPlaceholderOrExcludedStaffRecord(rec: any): boolean {
  if (!rec || typeof rec !== 'object') return true;
  const em = String(rec.email || '').trim().toLowerCase();
  const fullNorm = String(rec.full_name || rec.fullName || rec.name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  const combinedNorm = `${String(rec.first_name || rec.firstName || '').trim()} ${String(
    rec.last_name || rec.lastName || ''
  ).trim()}`
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (
    em === 'liliankobusingye@mkadvocates.ug' ||
    em === 'admin.fortportal@mkadvocates.ug' ||
    em === 'clerk.fortportal@mkadvocates.ug' ||
    em === 'sarah.namatovu@mkadvocates.ug' ||
    em === 'staff@mkadvocates.ug' ||
    em.startsWith('firm_staff') ||
    em.startsWith('firmstaff') ||
    fullNorm === 'lilian kobusingye' ||
    combinedNorm === 'lilian kobusingye' ||
    fullNorm === 'joanita akello' ||
    combinedNorm === 'joanita akello' ||
    fullNorm === 'ivan sserunjogi' ||
    combinedNorm === 'ivan sserunjogi'
  ) {
    return true;
  }
  return false;
}

function mergeApproverFlagsServer(
  prev: any,
  incoming: any
): {
  can_approve_leave?: boolean;
  is_level1_approver?: boolean;
  is_level2_approver?: boolean;
  is_final_approver?: boolean;
  approverFlagsUpdatedAt?: string;
} {
  const prevFlagMs = Date.parse(String(prev?.approverFlagsUpdatedAt || '')) || 0;
  const incomingFlagMs = Date.parse(String(incoming?.approverFlagsUpdatedAt || '')) || 0;
  const incomingUpdatedMs =
    Date.parse(String(incoming?.updated || incoming?.updated_at || incoming?.updatedAt || '')) || 0;

  const hasPrevFlags =
    prev &&
    (prev.can_approve_leave !== undefined ||
      prev.canApproveLeave !== undefined ||
      prev.is_level1_approver !== undefined ||
      prev.isLevel1Approver !== undefined ||
      prev.is_level2_approver !== undefined ||
      prev.isLevel2Approver !== undefined ||
      prev.is_final_approver !== undefined ||
      prev.isFinalApprover !== undefined);

  const incomingHasExplicitCan =
    typeof incoming?.can_approve_leave === 'boolean' || typeof incoming?.canApproveLeave === 'boolean';
  const prevHasExplicitCan =
    typeof prev?.can_approve_leave === 'boolean' || typeof prev?.canApproveLeave === 'boolean';
  const incomingHasExplicitFlagWrite = incomingFlagMs > 0 && incomingFlagMs >= prevFlagMs;
  const incomingMissingGranular =
    incoming?.is_level1_approver === undefined &&
    incoming?.isLevel1Approver === undefined &&
    incoming?.is_level2_approver === undefined &&
    incoming?.isLevel2Approver === undefined &&
    incoming?.is_final_approver === undefined &&
    incoming?.isFinalApprover === undefined;

  const preferPrevFlags = Boolean(
    hasPrevFlags &&
      !incomingHasExplicitFlagWrite &&
      (prevFlagMs > 0 || (incomingMissingGranular && !incomingHasExplicitCan)) &&
      (prevFlagMs >= incomingUpdatedMs - 5000 ||
        (incomingMissingGranular && !incomingHasExplicitCan) ||
        // If PocketBase collection does not persist granular approver columns, PB records return false/undefined
        // even after later edits to unrelated fields (e.g. phone/birthday); preserve server-saved flags
        // unless PB explicitly updated can_approve_leave or shows a true flag or incoming explicitly saved flags.
        (prevFlagMs > 0 &&
          !incomingHasExplicitCan &&
          !Boolean(incoming?.is_level1_approver ?? incoming?.isLevel1Approver) &&
          !Boolean(incoming?.is_level2_approver ?? incoming?.isLevel2Approver) &&
          !Boolean(incoming?.is_final_approver ?? incoming?.isFinalApprover)))
  );

  const pick = (
    snake: 'is_level1_approver' | 'is_level2_approver' | 'is_final_approver',
    camel: 'isLevel1Approver' | 'isLevel2Approver' | 'isFinalApprover'
  ): boolean | undefined => {
    const prevVal = prev?.[snake] !== undefined ? prev[snake] : prev?.[camel];
    const incVal = incoming?.[snake] !== undefined ? incoming[snake] : incoming?.[camel];
    if (preferPrevFlags && prevVal !== undefined) return Boolean(prevVal);
    if (incVal !== undefined) return Boolean(incVal);
    if (prevVal !== undefined) return Boolean(prevVal);
    return undefined;
  };

  const rawL1 = pick('is_level1_approver', 'isLevel1Approver');
  const rawL2 = pick('is_level2_approver', 'isLevel2Approver');
  const rawFinal = pick('is_final_approver', 'isFinalApprover');

  const prevCan =
    typeof prev?.can_approve_leave === 'boolean'
      ? prev.can_approve_leave
      : typeof prev?.canApproveLeave === 'boolean'
      ? prev.canApproveLeave
      : undefined;
  const incCan =
    typeof incoming?.can_approve_leave === 'boolean'
      ? incoming.can_approve_leave
      : typeof incoming?.canApproveLeave === 'boolean'
      ? incoming.canApproveLeave
      : undefined;

  let resolvedCan: boolean | undefined;
  if (incomingHasExplicitFlagWrite && incCan !== undefined) {
    resolvedCan = incCan;
  } else if (preferPrevFlags && prevCan !== undefined) {
    resolvedCan = prevCan;
  } else if (incCan !== undefined) {
    resolvedCan = incCan;
  } else if (prevCan !== undefined) {
    resolvedCan = prevCan;
  } else if (rawL1 !== undefined || rawL2 !== undefined || rawFinal !== undefined) {
    resolvedCan = Boolean(rawL1 || rawL2 || rawFinal);
  }

  const hydrateAllTrue = resolvedCan === true && !rawL1 && !rawL2 && !rawFinal;
  const l1 = resolvedCan === false ? false : hydrateAllTrue ? true : rawL1;
  const l2 = resolvedCan === false ? false : hydrateAllTrue ? true : rawL2;
  const lf = resolvedCan === false ? false : hydrateAllTrue ? true : rawFinal;

  const bestFlagAt =
    incomingFlagMs >= prevFlagMs
      ? incoming?.approverFlagsUpdatedAt || prev?.approverFlagsUpdatedAt
      : prev?.approverFlagsUpdatedAt || incoming?.approverFlagsUpdatedAt;

  return {
    ...(resolvedCan !== undefined ? { can_approve_leave: resolvedCan } : {}),
    ...(l1 !== undefined ? { is_level1_approver: l1 } : {}),
    ...(l2 !== undefined ? { is_level2_approver: l2 } : {}),
    ...(lf !== undefined ? { is_final_approver: lf } : {}),
    ...(bestFlagAt ? { approverFlagsUpdatedAt: String(bestFlagAt) } : {}),
  };
}

function upsertMirroredEmployeesToDb(
  records: any[],
  options?: { pruneMissing?: boolean }
): void {
  if (!Array.isArray(records) || records.length === 0) return;
  try {
    const db = readDatabase();
    const existing: any[] = Array.isArray((db as any).employees) ? (db as any).employees : [];
    const existingById = new Map<string, any>();
    const existingByUserId = new Map<string, any>();
    const existingByEmail = new Map<string, any>();
    existing.forEach((e: any) => {
      if (!e || typeof e !== 'object') return;
      const eid = String(e.id || '').trim();
      const uid = String(e.user_id || '').trim();
      const em = String(e.email || '').trim().toLowerCase();
      if (eid) existingById.set(eid, e);
      if (uid) existingByUserId.set(uid, e);
      if (em) existingByEmail.set(em, e);
    });

    const byId = new Map<string, any>();
    const byUserId = new Map<string, string>();
    const byEmail = new Map<string, string>();

    const isAllowed = (emp: any): boolean => {
      if (isPlaceholderOrExcludedStaffRecord(emp)) return false;
      const empId = String(emp?.id || '').trim();
      const uid = String(emp?.user_id || '').trim();
      const em = String(emp?.email || '').trim().toLowerCase();
      if (!empId && !uid && !em) return false;
      if (
        isRecentlyDeletedUser(empId, em) ||
        isPersistedDeletedUser(db, empId, em) ||
        (uid && (isRecentlyDeletedUser(uid, em) || isPersistedDeletedUser(db, uid, em)))
      ) {
        return false;
      }
      return true;
    };

    const upsertIntoMaps = (emp: any) => {
      if (!isAllowed(emp)) return;
      const empId = String(emp?.id || '').trim();
      const uid = String(emp?.user_id || '').trim();
      const em = String(emp?.email || '').trim().toLowerCase();
      const matchedKey =
        (empId && byId.has(empId) ? empId : '') ||
        (uid && byUserId.get(uid)) ||
        (em && byEmail.get(em)) ||
        empId ||
        uid ||
        em;
      const prev =
        byId.get(matchedKey) ||
        (empId ? existingById.get(empId) : undefined) ||
        (uid ? existingByUserId.get(uid) : undefined) ||
        (em ? existingByEmail.get(em) : undefined);
      const preservedFlags = mergeApproverFlagsServer(prev, emp);
      const prevUpdatedMs =
        Date.parse(String(prev?.updated || prev?.updated_at || prev?.updatedAt || '')) || 0;
      const empUpdatedMs =
        Date.parse(String(emp?.updated || emp?.updated_at || emp?.updatedAt || '')) || 0;
      const prevIsNewer = Boolean(prev && prevUpdatedMs > empUpdatedMs + 2000);
      const primary = prevIsNewer ? prev : emp;
      const secondary = prevIsNewer ? emp : prev;

      const pickNonEmpty = (primaryVal: any, secondaryVal: any) => {
        const p = typeof primaryVal === 'string' ? primaryVal.trim() : primaryVal;
        if (p !== undefined && p !== null && p !== '') return primaryVal;
        const s = typeof secondaryVal === 'string' ? secondaryVal.trim() : secondaryVal;
        return s !== undefined && s !== null && s !== '' ? secondaryVal : undefined;
      };
      const pickNonPlaceholderRole = (primaryVal: any, secondaryVal: any) => {
        const p = sanitizeRoleValueServer(primaryVal);
        if (p) return p;
        const s = sanitizeRoleValueServer(secondaryVal);
        return s || undefined;
      };
      const preservedBranchRole: Record<string, any> = {};
      if (prev) {
        const bId = pickNonEmpty(primary?.branch_id, secondary?.branch_id);
        const bName =
          pickNonEmpty(primary?.branch_name, secondary?.branch_name) ??
          pickNonEmpty(primary?.branchName, secondary?.branchName) ??
          pickNonEmpty(primary?.branch, secondary?.branch);
        const rVal = pickNonPlaceholderRole(primary?.role, secondary?.role);
        const rId = pickNonPlaceholderRole(primary?.role_id, secondary?.role_id);
        const rTitle = pickNonPlaceholderRole(
          primary?.role_title ?? primary?.roleTitle ?? primary?.job_title ?? primary?.title ?? primary?.position,
          secondary?.role_title ?? secondary?.roleTitle ?? secondary?.job_title ?? secondary?.title ?? secondary?.position
        );
        const deptClean =
          sanitizeDepartmentValueServer(primary?.department) ||
          sanitizeDepartmentValueServer(secondary?.department);
        const fName = pickNonEmpty(primary?.full_name, secondary?.full_name);
        const firstName = pickNonEmpty(primary?.first_name, secondary?.first_name);
        const lastName = pickNonEmpty(primary?.last_name, secondary?.last_name);
        const phoneVal = pickNonEmpty(primary?.phone_number, secondary?.phone_number);
        const dobVal = pickNonEmpty(
          primary?.date_of_birth ?? primary?.birth_date ?? primary?.dob,
          secondary?.date_of_birth ?? secondary?.birth_date ?? secondary?.dob
        );
        const statusVal = pickNonEmpty(primary?.status, secondary?.status);
        if (bId !== undefined) preservedBranchRole.branch_id = bId;
        if (bName !== undefined) preservedBranchRole.branch_name = bName;
        if (rVal !== undefined) preservedBranchRole.role = rVal;
        if (rId !== undefined) preservedBranchRole.role_id = rId;
        if (rTitle !== undefined) {
          preservedBranchRole.role_title = rTitle;
          preservedBranchRole.job_title = rTitle;
        }
        if (deptClean) preservedBranchRole.department = deptClean;
        if (fName !== undefined) preservedBranchRole.full_name = fName;
        if (firstName !== undefined) preservedBranchRole.first_name = firstName;
        if (lastName !== undefined) preservedBranchRole.last_name = lastName;
        if (phoneVal !== undefined) preservedBranchRole.phone_number = phoneVal;
        if (dobVal !== undefined) preservedBranchRole.date_of_birth = dobVal;
        if (statusVal !== undefined) preservedBranchRole.status = statusVal;
        if (primary?.is_active !== undefined) preservedBranchRole.is_active = Boolean(primary.is_active);
        else if (secondary?.is_active !== undefined) preservedBranchRole.is_active = Boolean(secondary.is_active);
        if (prevIsNewer && (prev.updated || prev.updated_at)) {
          preservedBranchRole.updated = prev.updated || prev.updated_at;
        }
      } else {
        const rVal = sanitizeRoleValueServer(emp?.role);
        const rId = sanitizeRoleValueServer(emp?.role_id);
        const rTitle = sanitizeRoleValueServer(
          emp?.role_title ?? emp?.roleTitle ?? emp?.job_title ?? emp?.title ?? emp?.position
        );
        const deptClean = sanitizeDepartmentValueServer(emp?.department);
        if (rVal) preservedBranchRole.role = rVal;
        if (rId) preservedBranchRole.role_id = rId;
        if (rTitle) {
          preservedBranchRole.role_title = rTitle;
          preservedBranchRole.job_title = rTitle;
        }
        if (deptClean) preservedBranchRole.department = deptClean;
      }
      const merged = prev
        ? { ...secondary, ...primary, ...preservedBranchRole, ...preservedFlags, id: empId || prev.id || matchedKey }
        : { ...emp, ...preservedBranchRole, ...preservedFlags, id: empId || matchedKey };
      if (isPlaceholderRoleValueServer(merged.role_title)) delete merged.role_title;
      if (merged.role_title) {
        merged.job_title = merged.role_title;
      } else if (isPlaceholderRoleValueServer(merged.job_title)) {
        delete merged.job_title;
      }
      if (!sanitizeDepartmentValueServer(merged.department)) delete merged.department;
      const mergedHasSystemAccount = Boolean(
        merged.has_user_account === true ||
          merged.is_system_user === true ||
          /^[a-zA-Z0-9]{15}$/.test(String(merged.user_id || '').trim())
      );
      if (!mergedHasSystemAccount) {
        merged.has_user_account = false;
        merged.is_system_user = false;
        merged.status = 'Inactive';
        merged.is_active = false;
      } else {
        merged.has_user_account = true;
        merged.is_system_user = true;
        const primaryStatusLower = String(
          (prev ? primary?.status : emp?.status) ?? merged.status ?? ''
        )
          .trim()
          .toLowerCase();
        const primaryIsActive = prev ? primary?.is_active : emp?.is_active;
        const resolvedActive =
          primaryIsActive === false
            ? false
            : primaryStatusLower === 'inactive' || primaryStatusLower === 'terminated'
            ? primaryIsActive === true && primaryStatusLower === 'inactive'
            : primaryIsActive !== undefined
            ? Boolean(primaryIsActive)
            : merged.is_active !== undefined
            ? Boolean(merged.is_active)
            : true;
        merged.is_active = resolvedActive;
        if (!resolvedActive) {
          merged.status = primaryStatusLower === 'terminated' ? 'Terminated' : 'Inactive';
        } else if (
          !String(merged.status || '').trim() ||
          ['inactive', 'terminated'].includes(String(merged.status || '').trim().toLowerCase())
        ) {
          merged.status = 'Active';
        }
      }
      const finalKey = String(merged.id || matchedKey);
      if (finalKey !== matchedKey) {
        byId.delete(matchedKey);
      }
      byId.set(finalKey, merged);
      if (uid) byUserId.set(uid, finalKey);
      if (em) byEmail.set(em, finalKey);
    };

    if (!options?.pruneMissing) {
      existing.forEach(upsertIntoMaps);
    }
    records.forEach(upsertIntoMaps);

    const next = Array.from(byId.values());
    if (JSON.stringify(next) !== JSON.stringify(existing)) {
      (db as any).employees = next;
      writeDatabase(db);
    }
  } catch (err) {
    console.error('[HR Mirror] Failed mirroring employees:', err);
  }
}

function isExplicitNonDefaultRoleServer(
  roleVal?: any,
  roleIdVal?: any,
  roleTitleVal?: any
): boolean {
  const r = sanitizeRoleValueServer(roleVal).toLowerCase();
  const rid = sanitizeRoleValueServer(roleIdVal).toLowerCase();
  const rt = sanitizeRoleValueServer(roleTitleVal).toLowerCase();
  const isDefaultRole = !r || r === 'lawyer' || r === 'staff' || r === 'user';
  const isDefaultRoleId =
    !rid || rid === 'role-advocate' || rid === 'lawyer' || rid === 'staff' || rid === 'user';
  const isDefaultRoleTitle =
    !rt ||
    rt === 'litigation advocate' ||
    rt === 'advocate' ||
    rt === 'lawyer' ||
    rt === 'staff' ||
    rt === 'user';
  return !isDefaultRole || !isDefaultRoleId || !isDefaultRoleTitle;
}

function upsertMirroredUsersToDb(pbUsers: any[]): void {
  if (!Array.isArray(pbUsers) || pbUsers.length === 0) return;
  try {
    const db = readDatabase();
    const existing: any[] = Array.isArray(db.users) ? [...db.users] : [];
    let changed = false;

    pbUsers.forEach((p: any) => {
      if (isPlaceholderOrExcludedStaffRecord(p)) return;
      const em = String(p?.email || '').trim().toLowerCase();
      const pid = String(p?.id || '').trim();
      if (!em && !pid) return;
      if (isRecentlyDeletedUser(pid, em) || isPersistedDeletedUser(db, pid, em)) return;

      const cleanPbRoleInput = sanitizeRoleValueServer(p.role_id || p.role);
      const cleanPbRoleTitleInput = sanitizeRoleValueServer(p.role_title || p.roleTitle || p.job_title || p.jobTitle);
      const rMeta = resolveCanonicalRole(
        cleanPbRoleInput,
        cleanPbRoleTitleInput,
        p.is_super_admin,
        em
      );
      const bMeta = resolveCanonicalBranch(
        p.branch_id || p.branchId,
        p.branch_name || p.branchName || p.branch
      );
      const fullName = String(p.full_name || p.name || em.split('@')[0] || 'Firm Staff').trim();
      const matchingIndices: number[] = [];
      existing.forEach((u: any, i: number) => {
        const uEm = String(u?.email || '').trim().toLowerCase();
        const uId = String(u?.id || '').trim();
        const uPbId = String(u?.pbUserId || '').trim();
        if (
          (em && uEm === em) ||
          (pid && (uId === pid || uPbId === pid))
        ) {
          matchingIndices.push(i);
        }
      });
      const idx = matchingIndices.length > 0 ? matchingIndices[0] : -1;
      // Remove any secondary duplicate rows in db.users matching this same user ID or email
      if (matchingIndices.length > 1) {
        for (let j = matchingIndices.length - 1; j >= 1; j -= 1) {
          existing.splice(matchingIndices[j], 1);
        }
        changed = true;
      }
      const dob = p.date_of_birth || p.birth_date || p.dob || p.birthday || undefined;

      if (idx >= 0) {
        const prev = existing[idx];
        const prevUpdatedMs = Date.parse(String(prev.updatedAt || prev.updated_at || '')) || 0;
        const pbUpdatedMs = Date.parse(String(p.updated || p.updated_at || '')) || 0;
        const cleanPrevRoleInput = sanitizeRoleValueServer(prev.roleId || prev.role_id || prev.role);
        const cleanPrevTitleInput = sanitizeRoleValueServer(prev.roleTitle || prev.role_title);
        const pbHasExplicitRole = isExplicitNonDefaultRoleServer(
          p.role,
          p.role_id,
          p.role_title
        );
        const prevHasNonDefaultRole = isExplicitNonDefaultRoleServer(
          prev.role,
          prev.roleId || prev.role_id,
          prev.roleTitle || prev.role_title
        );
        const prevSuperAdminMs = Date.parse(String(prev.superAdminUpdatedAt || '')) || 0;
        const effectivePrevMs = Math.max(prevUpdatedMs, prevSuperAdminMs);
        const preferPrevRole = Boolean(
          (cleanPrevRoleInput || cleanPrevTitleInput) &&
            (effectivePrevMs > pbUpdatedMs + 2000 ||
              (prevSuperAdminMs > 0 && prevSuperAdminMs >= pbUpdatedMs - 5000) ||
              (!pbHasExplicitRole && prevHasNonDefaultRole))
        );
        const resolvedRMeta = preferPrevRole
          ? resolveCanonicalRole(cleanPrevRoleInput, cleanPrevTitleInput, prev.isSuperAdmin ?? p.is_super_admin, em)
          : rMeta;
        const mergedUserFlags = mergeApproverFlagsServer(prev, p);
        const nextL1 =
          mergedUserFlags.is_level1_approver !== undefined
            ? Boolean(mergedUserFlags.is_level1_approver)
            : Boolean(prev.isLevel1Approver ?? prev.is_level1_approver);
        const nextL2 =
          mergedUserFlags.is_level2_approver !== undefined
            ? Boolean(mergedUserFlags.is_level2_approver)
            : Boolean(prev.isLevel2Approver ?? prev.is_level2_approver);
        const nextFinal =
          mergedUserFlags.is_final_approver !== undefined
            ? Boolean(mergedUserFlags.is_final_approver)
            : Boolean(prev.isFinalApprover ?? prev.is_final_approver);
        const nextCanApprove =
          mergedUserFlags.can_approve_leave !== undefined
            ? Boolean(mergedUserFlags.can_approve_leave)
            : Boolean(prev.canApproveLeave ?? prev.can_approve_leave ?? (nextL1 || nextL2 || nextFinal));
        const nextRoleTitle = preferPrevRole
          ? cleanPrevTitleInput || resolvedRMeta.roleTitle
          : cleanPbRoleTitleInput || resolvedRMeta.roleTitle || cleanPrevTitleInput;
        const nextSuspended = p.is_suspended !== undefined ? Boolean(p.is_suspended) : Boolean(prev.isSuspended ?? prev.is_suspended);
        const preservedUpdatedAt =
          effectivePrevMs > pbUpdatedMs
            ? prev.updatedAt || prev.updated_at || new Date(effectivePrevMs).toISOString()
            : p.updated || p.updated_at || prev.updatedAt || new Date().toISOString();
        const nextUser = {
          ...prev,
          id: prev.id === 'user-admin' ? prev.id : pid || prev.id,
          pbUserId: pid || prev.pbUserId,
          name: fullName || prev.name,
          full_name: fullName || prev.full_name || prev.name,
          email: em || prev.email,
          role: resolvedRMeta.role,
          roleId: resolvedRMeta.roleId,
          role_id: resolvedRMeta.roleId,
          roleTitle: nextRoleTitle,
          role_title: nextRoleTitle,
          jobTitle: nextRoleTitle,
          job_title: nextRoleTitle,
          branchId: bMeta.id,
          branch_id: bMeta.id,
          branchName: bMeta.name,
          branch_name: bMeta.name,
          isSuperAdmin: resolvedRMeta.isSuperAdmin,
          is_super_admin: resolvedRMeta.isSuperAdmin,
          isBranchAdmin: preferPrevRole && prev.isBranchAdmin !== undefined
            ? Boolean(prev.isBranchAdmin)
            : p.is_branch_admin !== undefined
            ? Boolean(p.is_branch_admin)
            : prev.isBranchAdmin,
          is_branch_admin: preferPrevRole && prev.isBranchAdmin !== undefined
            ? Boolean(prev.isBranchAdmin)
            : p.is_branch_admin !== undefined
            ? Boolean(p.is_branch_admin)
            : prev.isBranchAdmin,
          isLevel1Approver: nextL1,
          is_level1_approver: nextL1,
          isLevel2Approver: nextL2,
          is_level2_approver: nextL2,
          isFinalApprover: nextFinal,
          is_final_approver: nextFinal,
          canApproveLeave: nextCanApprove,
          can_approve_leave: nextCanApprove,
          ...(mergedUserFlags.approverFlagsUpdatedAt
            ? { approverFlagsUpdatedAt: mergedUserFlags.approverFlagsUpdatedAt }
            : {}),
          isSuspended: nextSuspended,
          is_suspended: nextSuspended,
          status: nextSuspended ? 'Inactive' : 'Active',
          isActive: !nextSuspended,
          is_active: !nextSuspended,
          hasUserAccount: true,
          has_user_account: true,
          isSystemUser: true,
          is_system_user: true,
          ...(p.employee_id ? { employee_id: p.employee_id, employeeId: p.employee_id } : {}),
          ...(dob ? { date_of_birth: dob, dateOfBirth: dob } : {}),
          ...(prev.superAdminUpdatedAt ? { superAdminUpdatedAt: prev.superAdminUpdatedAt } : {}),
          updatedAt: preservedUpdatedAt,
        };
        if (JSON.stringify(nextUser) !== JSON.stringify(prev)) {
          existing[idx] = nextUser;
          changed = true;
        }
      } else {
        const initL1 = Boolean(p.is_level1_approver);
        const initL2 = Boolean(p.is_level2_approver);
        const initFinal = Boolean(p.is_final_approver);
        const initCan = Boolean(
          p.can_approve_leave ?? p.canApproveLeave ?? (initL1 || initL2 || initFinal)
        );
        const initSuspended = Boolean(p.is_suspended);
        const initRoleTitle = cleanPbRoleTitleInput || rMeta.roleTitle;
        existing.push({
          id: pid || `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: fullName,
          full_name: fullName,
          email: em,
          role: rMeta.role,
          roleId: rMeta.roleId,
          roleTitle: initRoleTitle,
          role_title: initRoleTitle,
          jobTitle: initRoleTitle,
          job_title: initRoleTitle,
          branchId: bMeta.id,
          branchName: bMeta.name,
          isSuperAdmin: rMeta.isSuperAdmin,
          isBranchAdmin: Boolean(p.is_branch_admin ?? rMeta.isBranchAdmin),
          isLevel1Approver: initL1,
          is_level1_approver: initL1,
          isLevel2Approver: initL2,
          is_level2_approver: initL2,
          isFinalApprover: initFinal,
          is_final_approver: initFinal,
          canApproveLeave: initCan,
          can_approve_leave: initCan,
          isSuspended: initSuspended,
          is_suspended: initSuspended,
          status: initSuspended ? 'Inactive' : 'Active',
          isActive: !initSuspended,
          is_active: !initSuspended,
          hasUserAccount: true,
          has_user_account: true,
          isSystemUser: true,
          is_system_user: true,
          ...(p.employee_id ? { employee_id: p.employee_id, employeeId: p.employee_id } : {}),
          ...(dob ? { date_of_birth: dob, dateOfBirth: dob } : {}),
          updatedAt: p.updated || p.updated_at || new Date().toISOString(),
        });
        changed = true;
      }
    });

    if (changed) {
      db.users = existing;
      writeDatabase(db);
    }
  } catch (err) {
    console.error('[Users Mirror] Failed mirroring users:', err);
  }
}

function parseServerLeaveEmbeddedMeta(record: any): Record<string, any> | null {
  if (!record || typeof record !== 'object') return null;
  const fields = [record.reason, record.notes, record.workflow_meta];
  for (const field of fields) {
    if (typeof field !== 'string') continue;
    const idx = field.lastIndexOf('[MK_LEAVE_META]:');
    if (idx < 0) continue;
    try {
      const parsed = JSON.parse(field.slice(idx + '[MK_LEAVE_META]:'.length).trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, any>;
      }
    } catch {
      // ignore malformed embedded meta
    }
  }
  return null;
}

function getServerLeaveStageRank(record: any): number {
  const embedded = parseServerLeaveEmbeddedMeta(record);
  const rawStage = String(
    record?.workflow_stage || record?.workflowStage || embedded?.st || embedded?.workflowStage || ''
  )
    .trim()
    .toLowerCase();
  const rawStatus = String(record?.status || '').trim().toLowerCase();
  if (
    rawStage === 'approved' ||
    rawStage === 'final_approved' ||
    rawStage === 'rejected' ||
    rawStage === 'declined' ||
    rawStage === 'cancelled' ||
    rawStage === 'canceled' ||
    rawStage === 'withdrawn' ||
    rawStatus === 'rejected' ||
    rawStatus === 'declined' ||
    rawStatus === 'cancelled' ||
    rawStatus === 'canceled' ||
    ((rawStatus === 'approved' || rawStatus === 'active' || rawStatus === 'on leave') &&
      rawStage !== 'level1_approved' &&
      rawStage !== 'awaiting_final_approval' &&
      rawStage !== 'forwarded')
  ) {
    return 4;
  }
  if (rawStage === 'awaiting_final_approval' || rawStage === 'forwarded') return 2;
  if (rawStage === 'level1_approved') return 1;
  return 0;
}

function getServerLeaveFreshnessMs(record: any): number {
  const embedded = parseServerLeaveEmbeddedMeta(record);
  const candidates = [
    record?.final_decided_at,
    embedded?.fat,
    record?.forwarded_at,
    embedded?.fbat,
    record?.cancelled_at,
    embedded?.ca,
    record?.level1_decided_at,
    embedded?.l1at,
    record?.updated,
    record?.updated_at,
    record?.created,
    record?.created_at,
  ];
  let maxMs = 0;
  for (const c of candidates) {
    if (!c) continue;
    const ms = Date.parse(String(c));
    if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
  }
  return maxMs;
}

function normalizeServerCalendarDate(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const isoPrefix = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (isoPrefix) return isoPrefix[1];
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return s.slice(0, 10);
  const y = parsed.getUTCFullYear();
  const m = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  const d = String(parsed.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function resolveServerLeaveDateRange(record: any): { startDate: string; endDate: string } {
  const startDate = normalizeServerCalendarDate(
    record?.start_date || record?.startDate || record?.from_date || record?.fromDate
  );
  const endDate =
    normalizeServerCalendarDate(
      record?.end_date ||
        record?.endDate ||
        record?.to_date ||
        record?.toDate ||
        record?.return_date ||
        record?.returnDate
    ) || startDate;
  return { startDate, endDate };
}

function getServerConfiguredHolidays(): any[] | undefined {
  try {
    const db = readDatabase();
    const list = (db as any)?.systemSettings?.publicHolidays;
    return Array.isArray(list) && list.length > 0 ? list : undefined;
  } catch {
    return undefined;
  }
}

function computeServerLeaveWorkingDays(record: any, configuredHolidays?: any[]): number {
  const { startDate, endDate } = resolveServerLeaveDateRange(record);
  if (startDate && endDate) {
    const computed = calculateUgandaWorkingDays(startDate, endDate, configuredHolidays);
    if (Number.isFinite(computed) && computed > 0) return computed;
  }
  const fallback = Number(
    record?.days_count ??
      record?.days ??
      record?.requested_working_days ??
      record?.counted_working_days
  );
  return Number.isFinite(fallback) && fallback > 0 ? Math.round(fallback) : 0;
}

function normalizeServerLeaveRecord(record: any, configuredHolidays?: any[]): any {
  if (!record || typeof record !== 'object') return record;
  const { startDate, endDate } = resolveServerLeaveDateRange(record);
  const computedDays = computeServerLeaveWorkingDays(record, configuredHolidays);
  const rawStored = Number(record.days_count ?? record.days);
  const effectiveDays =
    computedDays > 0
      ? computedDays
      : Number.isFinite(rawStored) && rawStored > 0
      ? Math.round(rawStored)
      : 0;
  return {
    ...record,
    ...(startDate ? { start_date: startDate, from_date: startDate } : {}),
    ...(endDate ? { end_date: endDate, return_date: endDate } : {}),
    ...(effectiveDays > 0
      ? {
          days_count: effectiveDays,
          days: effectiveDays,
          requested_working_days: effectiveDays,
          counted_working_days: effectiveDays,
        }
      : {}),
  };
}

function getServerLeaveForwardHistoryCount(record: any): number {
  const embedded = parseServerLeaveEmbeddedMeta(record);
  const embCount = Array.isArray(embedded?.fh) ? embedded.fh.length : 0;
  const rawCount = Array.isArray(record?.forward_history) ? record.forward_history.length : 0;
  return Math.max(embCount, rawCount);
}

function sortServerLeaveRecordsDeterministic(records: any[]): any[] {
  return [...records].sort((a, b) => {
    const diff = getServerLeaveFreshnessMs(b) - getServerLeaveFreshnessMs(a);
    if (diff !== 0) return diff;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });
}

function mergeTwoLeaveRecordsServer(existing: any, incoming: any): any {
  if (!existing) return normalizeServerLeaveRecord(incoming);
  if (!incoming) return normalizeServerLeaveRecord(existing);
  const exRank = getServerLeaveStageRank(existing);
  const inRank = getServerLeaveStageRank(incoming);
  const exFresh = getServerLeaveFreshnessMs(existing);
  const inFresh = getServerLeaveFreshnessMs(incoming);
  const exFh = getServerLeaveForwardHistoryCount(existing);
  const inFh = getServerLeaveForwardHistoryCount(incoming);
  const preferIncoming =
    inRank > exRank ||
    (inRank === exRank &&
      (inFresh > exFresh || (inFresh === exFresh && inFh >= exFh)));

  const primary = preferIncoming ? incoming : existing;
  const secondary = preferIncoming ? existing : incoming;
  const merged: Record<string, any> = { ...secondary };

  for (const [key, value] of Object.entries(primary)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    if (Array.isArray(value) && value.length === 0 && Array.isArray(secondary[key]) && secondary[key].length > 0) {
      continue;
    }
    merged[key] = value;
  }

  const primaryReason = String(primary?.reason || '');
  const secondaryReason = String(secondary?.reason || '');
  const primaryHasMeta = primaryReason.includes('[MK_LEAVE_META]:');
  const secondaryHasMeta = secondaryReason.includes('[MK_LEAVE_META]:');
  if (!primaryHasMeta && secondaryHasMeta) {
    merged.reason = secondaryReason;
  } else if (primaryHasMeta) {
    merged.reason = primaryReason;
  }

  return normalizeServerLeaveRecord(merged);
}

function upsertMirroredLeaveRequestsToDb(
  records: any[],
  options?: { pruneMissing?: boolean }
): void {
  if (!Array.isArray(records) || records.length === 0) return;
  try {
    const db = readDatabase();
    const configuredHolidays = Array.isArray((db as any)?.systemSettings?.publicHolidays)
      ? (db as any).systemSettings.publicHolidays
      : undefined;
    const existing: any[] = Array.isArray((db as any).leaveRequests) ? (db as any).leaveRequests : [];
    const byId = new Map<string, any>();
    if (!options?.pruneMissing) {
      existing.forEach((r: any) => {
        const id = String(r?.id || '').trim();
        if (id) byId.set(id, normalizeServerLeaveRecord(r, configuredHolidays));
      });
    }
    records.forEach((r: any) => {
      const id = String(r?.id || '').trim();
      if (!id) return;
      const normalized = normalizeServerLeaveRecord(r, configuredHolidays);
      const prev = byId.get(id);
      byId.set(id, prev ? mergeTwoLeaveRecordsServer(prev, normalized) : normalized);
    });
    const next = sortServerLeaveRecordsDeterministic(Array.from(byId.values()));
    if (JSON.stringify(next) !== JSON.stringify(existing)) {
      (db as any).leaveRequests = next;
      writeDatabase(db);
    }
  } catch (err) {
    console.error('[Leave Mirror] Failed mirroring leave requests:', err);
  }
}

function upsertMirroredCasesToDb(records: any[]): void {
  if (!Array.isArray(records) || records.length === 0) return;
  try {
    const db = readDatabase();
    const existing: any[] = Array.isArray(db.cases) ? db.cases : [];
    const byId = new Map<string, any>();
    existing.forEach((c: any) => {
      const id = String(c?.id || '').trim();
      if (id) byId.set(id, c);
    });
    records.forEach((c: any) => {
      const id = String(c?.id || '').trim();
      if (!id) return;
      const prev = byId.get(id);
      byId.set(id, prev ? { ...prev, ...c } : c);
    });
    const next = Array.from(byId.values());
    if (next.length !== existing.length || JSON.stringify(next.slice(0, 20)) !== JSON.stringify(existing.slice(0, 20))) {
      db.cases = next;
      writeDatabase(db);
    }
  } catch (err) {
    console.error('[Cases Mirror] Failed mirroring cases:', err);
  }
}

// Middleware
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Strict Privacy & Anti-Scraping / AI Crawler Block Middleware
app.use((req, res, next) => {
  // Enforce zero-indexing, strict referrer privacy, and anti-AI training headers
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, notranslate, noimageindex');
  res.setHeader('X-AI-Training', 'prohibited');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Permissions-Policy', 'interest-cohort=(), browsing-topics=(), conversion-measurement=(), attribution-reporting=()');

  // Prevent caching of confidential client matters and database records
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }

  // Block unauthorized direct access to sensitive workspace files and databases
  const normalizedPath = req.path.toLowerCase();
  const restrictedPaths = ['/server_data', '/backups', '/.env', '/.git', '/metadata.json', '/package.json', '/tsconfig.json'];
  if (restrictedPaths.some((p) => normalizedPath.startsWith(p))) {
    return res.status(403).json({
      error: 'Access Denied: Protected firm workspace boundary.',
    });
  }

  // Intercept and block AI Studio, AI scrapers, telemetry harvesters, and automated web crawlers
  const userAgent = (req.headers['user-agent'] || '').toLowerCase();
  const blockedAgents = [
    'gptbot',
    'chatgpt-user',
    'google-extended',
    'google-inspectiontool',
    'aistudio',
    'ai-studio',
    'claudebot',
    'claude-web',
    'anthropic',
    'ccbot',
    'bytespider',
    'diffbot',
    'perplexitybot',
    'applebot-extended',
    'omgilibot',
    'cohere-ai',
    'scrapy',
    'timpibot',
    'youbot',
    'headlesschrome',
    'puppeteer',
    'phantomjs',
    'selenium',
  ];

  if (blockedAgents.some((bot) => userAgent.includes(bot))) {
    return res.status(403).json({
      error: 'Access Forbidden: MK Advocates privacy perimeter blocks external AI indexing, telemetry, and automated data scraping.',
    });
  }

  next();
});

// CORS headers for local / cross-origin / cPanel proxy access
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header(
    'Access-Control-Allow-Headers',
    'Origin, X-Requested-With, Content-Type, Accept, Authorization, x-user-id, x-user-email, x-user-role, x-user-branch-id'
  );
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// Central Multi-Computer Database API Endpoints
app.get('/api/health', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    ok: true,
    status: 'online',
    server: 'MK Central Litigation Backend (Multi-Workstation Sync)',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/database', (req: Request, res: Response) => {
  const db = readDatabase();
  const safeDb = {
    ...db,
    ftb_mortgages: [],
    opb_mortgages: [],
    mortgage_access_requests: [],
    mail_accounts: [],
    email_messages: [],
    users: (db.users || []).map(sanitizeUserRecordForClient),
  };
  res.json({
    success: true,
    data: safeDb,
    syncedAt: db.lastUpdated,
  });
});

// Shared Firm Announcements API (cross-device sync when PocketBase firm_announcements is absent)
app.get('/api/announcements', (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const list: any[] = Array.isArray((db as any).announcements) ? (db as any).announcements : [];
    const sorted = [...list].sort((a, b) => {
      if (Boolean(a?.pinned) !== Boolean(b?.pinned)) return a?.pinned ? -1 : 1;
      const aMs = Date.parse(String(a?.createdAtIso || a?.created_at || 0)) || 0;
      const bMs = Date.parse(String(b?.createdAtIso || b?.created_at || 0)) || 0;
      return bMs - aMs;
    });
    return res.json({ success: true, data: sorted });
  } catch (err: any) {
    return res.status(500).json({ success: false, data: [], error: err?.message || 'Failed to read announcements.' });
  }
});

app.post('/api/announcements', async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verified = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required to publish an announcement.' });
    }
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const content = String(body.body || body.message || '').trim();
    if (!title || !content) {
      return res.status(400).json({ success: false, error: 'Announcement title and body are required.' });
    }
    const nowIso = String(body.createdAtIso || body.created_at || new Date().toISOString());
    const id = String(body.id || `ann_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`).trim();
    const record = {
      id,
      title,
      body: content,
      category: String(body.category || 'General').trim(),
      priority: String(body.priority || 'Normal').toLowerCase() === 'urgent' ? 'Urgent' : 'Normal',
      pinned: Boolean(body.pinned),
      issuer: String(body.issuer || verified.full_name || verified.name || verified.email || 'Firm Staff').trim(),
      issuerEmail: String(body.issuerEmail || body.issuer_email || verified.email || '').trim() || undefined,
      issuerRole: String(body.issuerRole || body.issuer_role || verified.role_title || verified.role || '').trim() || undefined,
      branchScope: String(body.branchScope || body.branch_scope || 'All Branches').trim(),
      createdAtIso: nowIso,
      isSeed: false,
    };
    const db = readDatabase();
    const current: any[] = Array.isArray((db as any).announcements) ? (db as any).announcements : [];
    const filtered = current.filter((item: any) => String(item?.id || '') !== id);
    (db as any).announcements = [record, ...filtered];
    writeDatabase(db);
    return res.status(201).json({ success: true, data: record });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to publish announcement.' });
  }
});

app.patch('/api/announcements/:id', async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verified = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required to update an announcement.' });
    }
    const targetId = String(req.params.id || '').trim();
    if (!targetId) {
      return res.status(400).json({ success: false, error: 'Announcement id is required.' });
    }
    const db = readDatabase();
    const current: any[] = Array.isArray((db as any).announcements) ? (db as any).announcements : [];
    let updatedItem: any = null;
    const next = current.map((item: any) => {
      if (String(item?.id || '') !== targetId) return item;
      updatedItem = {
        ...item,
        ...(req.body?.pinned !== undefined ? { pinned: Boolean(req.body.pinned) } : {}),
        ...(req.body?.title !== undefined ? { title: String(req.body.title).trim() } : {}),
        ...(req.body?.body !== undefined ? { body: String(req.body.body).trim() } : {}),
      };
      return updatedItem;
    });
    if (!updatedItem) {
      return res.status(404).json({ success: false, error: 'Announcement not found.' });
    }
    (db as any).announcements = next;
    writeDatabase(db);
    return res.json({ success: true, data: updatedItem });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to update announcement.' });
  }
});

app.delete('/api/announcements/:id', async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verified = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required to delete an announcement.' });
    }
    const targetId = String(req.params.id || '').trim();
    if (!targetId) {
      return res.status(400).json({ success: false, error: 'Announcement id is required.' });
    }
    const db = readDatabase();
    const current: any[] = Array.isArray((db as any).announcements) ? (db as any).announcements : [];
    (db as any).announcements = current.filter((item: any) => String(item?.id || '') !== targetId);
    writeDatabase(db);
    return res.json({ success: true, deletedId: targetId });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to delete announcement.' });
  }
});

const recentlyDeletedUserTombstones = new Map<string, number>();

function markDeletedUserTombstone(id?: string | null, email?: string | null): void {
  const expiresAt = Date.now() + 5 * 60 * 1000;
  const cleanId = String(id || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanId) recentlyDeletedUserTombstones.set(`id:${cleanId}`, expiresAt);
  if (cleanEmail) recentlyDeletedUserTombstones.set(`email:${cleanEmail}`, expiresAt);
}

function clearDeletedUserTombstone(id?: string | null, email?: string | null): void {
  const cleanId = String(id || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanId) recentlyDeletedUserTombstones.delete(`id:${cleanId}`);
  if (cleanEmail) recentlyDeletedUserTombstones.delete(`email:${cleanEmail}`);
}

function isRecentlyDeletedUser(id?: string | null, email?: string | null): boolean {
  const now = Date.now();
  const cleanId = String(id || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const idExp = cleanId ? recentlyDeletedUserTombstones.get(`id:${cleanId}`) : undefined;
  if (idExp && idExp > now) return true;
  if (idExp) recentlyDeletedUserTombstones.delete(`id:${cleanId}`);
  const emailExp = cleanEmail ? recentlyDeletedUserTombstones.get(`email:${cleanEmail}`) : undefined;
  if (emailExp && emailExp > now) return true;
  if (emailExp) recentlyDeletedUserTombstones.delete(`email:${cleanEmail}`);
  return false;
}

function isPersistedDeletedUser(
  db: { deletedUsers?: Array<{ id?: string; email?: string }> } | null | undefined,
  id?: string | null,
  email?: string | null
): boolean {
  const cleanId = String(id || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanEmail === 'infosightug@gmail.com' || cleanId === 'user-admin') return false;
  const list = Array.isArray(db?.deletedUsers) ? db!.deletedUsers! : [];
  return list.some(
    (entry) =>
      (cleanId && entry?.id && String(entry.id).trim() === cleanId) ||
      (cleanEmail && entry?.email && String(entry.email).trim().toLowerCase() === cleanEmail)
  );
}

function persistDeletedUser(
  db: { deletedUsers?: Array<{ id?: string; email?: string; deletedAt: string }> },
  id?: string | null,
  email?: string | null
): void {
  const cleanId = String(id || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanId && !cleanEmail) return;
  if (cleanEmail === 'infosightug@gmail.com' || cleanId === 'user-admin') return;
  markDeletedUserTombstone(cleanId, cleanEmail);
  const current = Array.isArray(db.deletedUsers) ? [...db.deletedUsers] : [];
  const already = current.some(
    (entry) =>
      (cleanId && entry?.id && String(entry.id).trim() === cleanId) ||
      (cleanEmail && entry?.email && String(entry.email).trim().toLowerCase() === cleanEmail)
  );
  if (!already) {
    current.push({
      ...(cleanId ? { id: cleanId } : {}),
      ...(cleanEmail ? { email: cleanEmail } : {}),
      deletedAt: new Date().toISOString(),
    });
    db.deletedUsers = current;
  }
}

function clearPersistedDeletedUser(
  db: { deletedUsers?: Array<{ id?: string; email?: string; deletedAt?: string }> },
  id?: string | null,
  email?: string | null
): void {
  clearDeletedUserTombstone(id, email);
  if (!Array.isArray(db.deletedUsers) || db.deletedUsers.length === 0) return;
  const cleanId = String(id || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  db.deletedUsers = db.deletedUsers.filter(
    (entry) =>
      !(
        (cleanId && entry?.id && String(entry.id).trim() === cleanId) ||
        (cleanEmail && entry?.email && String(entry.email).trim().toLowerCase() === cleanEmail)
      )
  );
}

app.post('/api/database', (req: Request, res: Response) => {
  const { cases, hearings, documents, mortgages, ftb_mortgages, opb_mortgages, branches, users, roles, systemSettings } = req.body;
  const current = readDatabase();

  // Protect server-persisted staff records and credentials against stale client /api/database overwrites
  let mergedUsers: any[] = Array.isArray(current.users) ? [...current.users] : [];
  if (Array.isArray(users)) {
    const mergedByEmail = new Map<string, any>();
    (current.users || []).forEach((u: any) => {
      if (isRecentlyDeletedUser(u?.id, u?.email) || isPersistedDeletedUser(current, u?.id, u?.email)) return;
      const em = String(u?.email || '').trim().toLowerCase();
      const key = em || (u?.id ? `id:${u.id}` : '');
      if (key) mergedByEmail.set(key, u);
    });
    users.forEach((incoming: any) => {
      if (isRecentlyDeletedUser(incoming?.id, incoming?.email) || isPersistedDeletedUser(current, incoming?.id, incoming?.email)) return;
      const em = String(incoming?.email || '').trim().toLowerCase();
      const key = em || (incoming?.id ? `id:${incoming.id}` : '');
      if (!key) return;
      const existing = mergedByEmail.get(key);
      if (existing) {
        const exTime = existing.updatedAt ? new Date(existing.updatedAt).getTime() : 0;
        const inTime = incoming?.updatedAt ? new Date(incoming.updatedAt).getTime() : 0;
        if (exTime >= inTime) {
          mergedByEmail.set(key, {
            ...incoming,
            ...existing,
            password: existing.password || incoming.password,
            temporaryPassword: existing.temporaryPassword ?? incoming.temporaryPassword,
          });
        } else {
          mergedByEmail.set(key, {
            ...existing,
            ...incoming,
            password: incoming.password || existing.password,
          });
        }
      } else {
        mergedByEmail.set(key, incoming);
      }
    });
    mergedUsers = Array.from(mergedByEmail.values());
  }

  const updated = {
    ...current,
    cases: Array.isArray(cases) ? cases : current.cases,
    hearings: Array.isArray(hearings) ? hearings : current.hearings,
    documents: Array.isArray(documents) ? documents : current.documents,
    mortgages: Array.isArray(mortgages) ? mortgages : (current as any).mortgages || [],
    ftb_mortgages: (current as any).ftb_mortgages || [],
    opb_mortgages: (current as any).opb_mortgages || [],
    mortgage_access_requests: (current as any).mortgage_access_requests || [],
    branches: Array.isArray(branches) ? branches : current.branches,
    users: mergedUsers,
    roles: Array.isArray(roles) ? roles : current.roles,
    systemSettings: systemSettings !== undefined ? systemSettings : current.systemSettings,
  };

  const ok = writeDatabase(updated);
  if (ok) {
    res.json({
      success: true,
      message: 'Central database updated successfully across all workstations.',
      lastUpdated: updated.lastUpdated,
      caseCount: updated.cases.length,
      mortgageCount: ((updated as any).mortgages || []).length,
    });
  } else {
    res.status(500).json({ success: false, error: 'Failed to write central database file.' });
  }
});

// Helper utilities for authoritative PocketBase case updates (updateRule & branch_id alignment)
function isServerCaseNoteOnlyUpdate(payload: Record<string, any> | null | undefined): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const ignored = new Set([
    'id',
    '_skipSupabaseSync',
    '_userId',
    '_userEmail',
    '_caseRef',
    '_mirrorOnly',
    '_previousId',
  ]);
  const allowed = new Set([
    'progressiveNotes',
    'progressive_notes',
    'lastUpdated',
    'updated_at',
  ]);
  const keys = Object.keys(payload).filter((k) => payload[k] !== undefined && !ignored.has(k));
  if (keys.length === 0) return false;
  const hasNotesArray =
    Array.isArray(payload.progressiveNotes) || Array.isArray(payload.progressive_notes);
  return hasNotesArray && keys.every((k) => allowed.has(k));
}

function resolveServerCaseActorFlags(verified: any) {
  const roleMeta = resolveCanonicalRole(
    verified?.role_id || verified?.role,
    verified?.role_title,
    verified?.is_super_admin,
    verified?.email
  );
  const email = String(verified?.email || '').trim().toLowerCase();
  const compactLocal = (email.split('@')[0] || '').replace(/[._-]+/g, '');
  const fullName = String(verified?.full_name || verified?.name || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const nameTokens = fullName ? fullName.split(' ').filter(Boolean) : [];
  const roleTitleLower = String(verified?.role_title || roleMeta.roleTitle || '')
    .trim()
    .toLowerCase();
  const roleNorm = String(roleMeta.role || '').trim().toLowerCase();
  const rawRoleNorm = String(verified?.role || '').trim().toLowerCase();
  const isOwnerEmail = email === 'infosightug@gmail.com';

  const isJanet =
    !isOwnerEmail &&
    !roleMeta.isSuperAdmin &&
    email !== 'charlesmuhumuza@mkadvocates.ug' &&
    Boolean(
      email === 'janetkemigisa@mkadvocates.ug' ||
        email === 'janet.kemigisa@mkadvocates.ug' ||
        email === 'janet_kemigisa@mkadvocates.ug' ||
        email === 'jkemigisa@mkadvocates.ug' ||
        compactLocal === 'janetkemigisa' ||
        compactLocal === 'kemigisajanet' ||
        compactLocal === 'jkemigisa' ||
        (compactLocal.includes('janet') && compactLocal.includes('kemigisa')) ||
        (nameTokens.includes('janet') && nameTokens.includes('kemigisa'))
    );

  const isBarbara =
    !isOwnerEmail &&
    !roleMeta.isSuperAdmin &&
    email !== 'charlesmuhumuza@mkadvocates.ug' &&
    Boolean(
      String(verified?.id || '').trim().toLowerCase() === 'user-finance-admin-barbara' ||
        email === 'barbaranyangoma@mkadvocates.ug' ||
        email === 'barbara.nyangoma@mkadvocates.ug' ||
        email === 'barbara_nyangoma@mkadvocates.ug' ||
        email === 'bnyangoma@mkadvocates.ug' ||
        compactLocal === 'barbaranyangoma' ||
        compactLocal === 'nyangomabarbara' ||
        compactLocal === 'bnyangoma' ||
        (compactLocal.includes('barbara') && compactLocal.includes('nyangoma')) ||
        (nameTokens.includes('barbara') && nameTokens.includes('nyangoma'))
    );

  const isMp =
    !isOwnerEmail &&
    !roleMeta.isSuperAdmin &&
    Boolean(
      roleNorm === 'managing_partner' ||
        roleMeta.roleId === 'role_managing_partner' ||
        email === 'charlesmuhumuza@mkadvocates.ug' ||
        roleTitleLower === 'managing partner'
    );

  const isKampalaOnlyAdmin = !isOwnerEmail && !roleMeta.isSuperAdmin && (isJanet || isBarbara || isMp);
  const isFinanceAssistant =
    !isOwnerEmail &&
    !roleMeta.isSuperAdmin &&
    !isKampalaOnlyAdmin &&
    Boolean(
      roleNorm === 'finance_assistant' ||
        roleMeta.roleId === 'role_finance_assistant' ||
        (roleTitleLower.includes('finance assistant') && !roleTitleLower.includes('admin'))
    );

  const isPbRuleSuperAdmin = Boolean(
    roleMeta.isSuperAdmin || verified?.is_super_admin === true || rawRoleNorm === 'super_admin'
  );
  const isGlobalCaseAdmin = Boolean(
    roleMeta.isSuperAdmin ||
      (!isKampalaOnlyAdmin &&
        !isFinanceAssistant &&
        (roleNorm === 'system_admin' || roleNorm === 'partner' || roleNorm === 'admin'))
  );

  return {
    roleMeta,
    isJanet,
    isBarbara,
    isMp,
    isKampalaOnlyAdmin,
    isFinanceAssistant,
    isPbRuleSuperAdmin,
    isGlobalCaseAdmin,
  };
}

async function pbFindSingleCaseByField(
  field: string,
  value: string,
  token: string
): Promise<any | null> {
  const cleanVal = String(value || '').trim();
  if (!cleanVal) return null;
  const qs = new URLSearchParams({
    filter: `${field}="${escapePbFilter(cleanVal)}"`,
    perPage: '1',
  }).toString();
  const res = await pbRequest<{ items?: any[] }>(`/api/collections/cases/records?${qs}`, {
    token,
  });
  if (res.ok && Array.isArray(res.data?.items) && res.data.items.length > 0) {
    return res.data.items[0];
  }
  return null;
}

function parseServerCaseMetadata(meta: any): Record<string, any> {
  if (!meta) return {};
  if (typeof meta === 'string') {
    try {
      const parsed = JSON.parse(meta);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof meta === 'object' ? { ...meta } : {};
}

function buildServerPbCasePatchPayload(
  rawUpdates: Record<string, any>,
  liveCase: Record<string, any>,
  verifiedUser: Record<string, any>,
  isNoteOnlyUpdate: boolean,
  isPbRuleSuperAdmin: boolean
): Record<string, any> {
  const existingMeta = parseServerCaseMetadata(liveCase?.metadata);
  const liveCanonicalBranch = resolveCanonicalBranch(
    liveCase?.branch_id || liveCase?.branchId,
    liveCase?.assigned_branch || liveCase?.branch_name || liveCase?.branchName || liveCase?.branch
  );
  const actorCanonicalBranch = resolveCanonicalBranch(
    verifiedUser?.branch_id || verifiedUser?.branchId,
    verifiedUser?.branch_name || verifiedUser?.branchName || verifiedUser?.branch
  );
  const pbAuthBranchId = String(verifiedUser?.branch_id || '').trim();
  const liveRawBranchId = String(liveCase?.branch_id || '').trim();

  if (isNoteOnlyUpdate) {
    const nextNotes = Array.isArray(rawUpdates.progressiveNotes)
      ? rawUpdates.progressiveNotes
      : Array.isArray(rawUpdates.progressive_notes)
      ? rawUpdates.progressive_notes
      : existingMeta.progressiveNotes || [];
    const alignedBranchId =
      !isPbRuleSuperAdmin && pbAuthBranchId && liveCanonicalBranch.id === actorCanonicalBranch.id
        ? pbAuthBranchId
        : liveRawBranchId || liveCanonicalBranch.id;

    return {
      branch_id: alignedBranchId,
      metadata: {
        ...existingMeta,
        progressiveNotes: nextNotes,
        lastUpdated: rawUpdates.lastUpdated || rawUpdates.updated_at || new Date().toISOString(),
      },
    };
  }

  const ignoredKeys = new Set([
    'id',
    '_caseRef',
    '_mirrorOnly',
    '_previousId',
    '_skipSupabaseSync',
    '_userId',
    '_userEmail',
    'collectionId',
    'collectionName',
    'created',
    'updated',
    'expand',
  ]);
  const payload: Record<string, any> = {};
  for (const [k, v] of Object.entries(rawUpdates || {})) {
    if (ignoredKeys.has(k) || v === undefined) continue;
    payload[k] = v;
  }

  // Merge metadata cleanly so partial updates never wipe existing metadata keys
  if (payload.metadata !== undefined) {
    const incomingMeta = parseServerCaseMetadata(payload.metadata);
    payload.metadata = { ...existingMeta, ...incomingMeta };
  }

  // Always resolve and preserve/populate a valid branch_id matching PocketBase's updateRule
  const hasExplicitBranch = Boolean(
    rawUpdates.branch_id ||
      rawUpdates.branchId ||
      rawUpdates.assigned_branch ||
      rawUpdates.branch_name ||
      rawUpdates.branchName ||
      rawUpdates.branch
  );
  const targetCanonicalBranch = hasExplicitBranch
    ? resolveCanonicalBranch(
        rawUpdates.branch_id || rawUpdates.branchId,
        rawUpdates.assigned_branch ||
          rawUpdates.branch_name ||
          rawUpdates.branchName ||
          rawUpdates.branch
      )
    : liveCanonicalBranch;

  const alignedBranchId =
    !isPbRuleSuperAdmin && pbAuthBranchId && targetCanonicalBranch.id === actorCanonicalBranch.id
      ? pbAuthBranchId
      : !hasExplicitBranch && liveRawBranchId && liveCanonicalBranch.id === targetCanonicalBranch.id
      ? liveRawBranchId
      : targetCanonicalBranch.id;

  payload.branch_id = alignedBranchId;
  if (hasExplicitBranch) {
    payload.assigned_branch = targetCanonicalBranch.name;
    payload.branch_name = targetCanonicalBranch.name;
    payload.branch = targetCanonicalBranch.name;
  }

  // Remove non-PocketBase camelCase aliases if snake_case equivalents exist
  delete payload.branchId;
  delete payload.branchName;

  return payload;
}

async function pbPatchCaseWithFieldPruning(
  caseId: string,
  token: string,
  initialPayload: Record<string, any>
): Promise<{ ok: boolean; status: number; data: any | null; error?: string }> {
  const workingPayload: Record<string, any> = { ...initialPayload };
  const prunableFields = new Set([
    'assigned_branch',
    'branch_name',
    'branch',
    'file_code',
    'mk_case_no',
    'case_number',
    'lead_advocate_id',
    'person_in_conduct_id',
    'employee_id',
    'person_in_conduct_ids',
    'filing_date',
    'next_hearing_date',
    'closed_date',
    'date_closed',
    'closing_date',
    'division',
    'court',
    'judge',
    'notes',
    'parties',
    'opposing_party',
    'is_archived',
    'is_urgent',
    'matter_type',
    'case_type',
    'client_name',
    'stage',
    'status',
  ]);

  let lastRes: { ok: boolean; status: number; data: any | null; error?: string } = {
    ok: false,
    status: 500,
    data: null,
    error: 'Failed to update case record.',
  };

  for (let attempt = 0; attempt < 6; attempt++) {
    lastRes = await pbRequest<any>(`/api/collections/cases/records/${encodeURIComponent(caseId)}`, {
      method: 'PATCH',
      token,
      body: workingPayload,
    });
    if (lastRes.ok) {
      return lastRes;
    }
    if (lastRes.status !== 400 || !lastRes.data?.data || typeof lastRes.data.data !== 'object') {
      return lastRes;
    }
    const invalidFields = Object.keys(lastRes.data.data);
    let prunedAny = false;
    for (const field of invalidFields) {
      // Never prune branch_id because PocketBase updateRule depends on it
      if (field === 'branch_id') continue;
      if (prunableFields.has(field) && field in workingPayload) {
        delete workingPayload[field];
        prunedAny = true;
      }
    }
    if (!prunedAny) {
      return lastRes;
    }
  }
  return lastRes;
}

// PostgreSQL-backed Case Management API Router (/api/cases, /api/cases/batch, /api/cases/:id)
app.use(
  '/api',
  createCasesRouter({
    readDatabase,
    writeDatabase,
    resolveCanonicalBranch,
    resolveActor: (req) => resolveRequestActor(req, readDatabase()),
    resolveVerifiedActor: async (req) => {
      const bearerToken = extractBearerToken(req);
      if (!bearerToken) return null;
      const verified = await pbVerifyUserToken(bearerToken);
      if (!verified) return null;
      const roleMeta = resolveCanonicalRole(
        verified.role_id || verified.role,
        verified.role_title,
        verified.is_super_admin,
        verified.email
      );
      const branchMeta = resolveCanonicalBranch(
        verified.branch_id || verified.branchId,
        verified.branch_name || verified.branchName || verified.branch
      );
      return {
        hasActor: true,
        id: String(verified.id || ''),
        name: String(verified.full_name || verified.name || '').trim(),
        email: String(verified.email || '').trim().toLowerCase(),
        roleId: roleMeta.roleId,
        role: roleMeta.role,
        roleTitle: String(verified.role_title || roleMeta.roleTitle || '').trim(),
        isSuperAdmin: roleMeta.isSuperAdmin,
        branchId: branchMeta.id,
        branchName: branchMeta.name,
      };
    },
    listPocketBaseCases: async (req) => {
      const bearerToken = extractBearerToken(req);
      const verified = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
      if (!verified) return null;

      const roleMeta = resolveCanonicalRole(
        verified.role_id || verified.role,
        verified.role_title,
        verified.is_super_admin,
        verified.email
      );
      const actorBranch = resolveCanonicalBranch(
        verified.branch_id || verified.branchId,
        verified.branch_name || verified.branchName || verified.branch
      );
      const roleNorm = String(roleMeta.role || '').toLowerCase();
      const titleNorm = String(verified.role_title || roleMeta.roleTitle || '').toLowerCase();
      const emailNorm = String(verified.email || '').trim().toLowerCase();
      const canViewAllBranches = Boolean(
        roleMeta.isSuperAdmin ||
          roleNorm === 'managing_partner' ||
          roleNorm === 'partner' ||
          roleNorm === 'lawyer' ||
          roleNorm === 'advocate' ||
          roleNorm === 'team_lead' ||
          roleNorm === 'administration_finance' ||
          roleNorm === 'finance_admin' ||
          roleNorm === 'admin_finance_assistant' ||
          roleNorm === 'finance_assistant' ||
          titleNorm.includes('managing partner') ||
          titleNorm.includes('advocate') ||
          titleNorm.includes('counsel') ||
          titleNorm.includes('lawyer') ||
          titleNorm.includes('team lead') ||
          titleNorm.includes('finance') ||
          emailNorm === 'janetkemigisa@mkadvocates.ug' ||
          emailNorm === 'barbaranyangoma@mkadvocates.ug'
      );

      let pbRes = await pbListCollectionWithMeta<any>('cases', bearerToken, {
        sort: '-created',
        perPage: '150',
      });
      if ((!pbRes.ok || pbRes.items.length === 0)) {
        const suToken = await getPbSuperuserToken();
        if (suToken) {
          pbRes = await pbListCollectionWithMeta<any>('cases', suToken, {
            sort: '-created',
            perPage: '150',
          });
        }
      }
      if (!pbRes.ok && pbRes.items.length === 0) {
        const db = readDatabase();
        const mirroredCases = Array.isArray(db.cases) ? db.cases : [];
        if (mirroredCases.length === 0) return null;
        if (canViewAllBranches) return mirroredCases;
        return mirroredCases.filter((row: any) => {
          const caseBranch = resolveCanonicalBranch(
            row?.branch_id || row?.branchId,
            row?.assigned_branch || row?.branch_name || row?.branchName || row?.branch
          );
          return caseBranch.id === actorBranch.id;
        });
      }
      if (canViewAllBranches && pbRes.items.length > 0) {
        upsertMirroredCasesToDb(pbRes.items);
      }
      if (canViewAllBranches) {
        return pbRes.items;
      }
      return pbRes.items.filter((row: any) => {
        const caseBranch = resolveCanonicalBranch(
          row?.branch_id || row?.branchId,
          row?.assigned_branch || row?.branch_name || row?.branchName || row?.branch
        );
        return caseBranch.id === actorBranch.id;
      });
    },
    updatePocketBaseCase: async (req, id, rawUpdates) => {
      const bearerToken = extractBearerToken(req);
      if (!bearerToken) {
        return {
          handled: true,
          ok: false,
          status: 401,
          error: 'Your sign-in session is missing or expired. Please sign in again to update this case.',
        };
      }

      const session = await pbVerifyUserSession(bearerToken);
      if (!session?.record) {
        return {
          handled: true,
          ok: false,
          status: 401,
          error: 'Your sign-in session has expired or is not authenticated. Please sign in again to update this case.',
        };
      }

      const verifiedUser = session.record;
      if (
        verifiedUser.is_suspended === true ||
        String(verifiedUser.status || '').trim().toLowerCase() === 'suspended'
      ) {
        return {
          handled: true,
          ok: false,
          status: 403,
          error: 'Access Denied: Your account is suspended and cannot modify cases.',
        };
      }

      const actorFlags = resolveServerCaseActorFlags(verifiedUser);
      if (actorFlags.isFinanceAssistant) {
        return {
          handled: true,
          ok: false,
          status: 403,
          error: 'Forbidden: Finance Assistant accounts have read-only access to litigation cases.',
        };
      }

      const isNoteOnlyUpdate = isServerCaseNoteOnlyUpdate(rawUpdates);
      const activeToken = session.token || bearerToken;

      // Resolve the exact live PocketBase case record by ID or escaped case_no / file_code
      let suToken: string | null | undefined = undefined;
      const getSuTokenOnce = async (): Promise<string | null> => {
        if (suToken === undefined) {
          suToken = await getPbSuperuserToken();
        }
        return suToken;
      };

      let liveCase: any | null = null;
      let pbUnreachable = false;

      const userGetRes = await pbRequest<any>(
        `/api/collections/cases/records/${encodeURIComponent(id)}`,
        { token: activeToken }
      );
      if (userGetRes.ok && userGetRes.data?.id) {
        liveCase = userGetRes.data;
      } else if (userGetRes.status === 0 || userGetRes.status >= 500) {
        pbUnreachable = true;
      }

      if (!liveCase && !pbUnreachable) {
        const adminTok = await getSuTokenOnce();
        if (adminTok) {
          const suGetRes = await pbRequest<any>(
            `/api/collections/cases/records/${encodeURIComponent(id)}`,
            { token: adminTok }
          );
          if (suGetRes.ok && suGetRes.data?.id) {
            liveCase = suGetRes.data;
          }
        }
      }

      if (!liveCase && !pbUnreachable) {
        const db = readDatabase();
        const mirroredMatch = (Array.isArray(db.cases) ? db.cases : []).find(
          (c: any) => String(c?.id || '') === id
        );
        const candidateRefs = Array.from(
          new Set(
            [
              rawUpdates?._caseRef,
              rawUpdates?.case_no,
              rawUpdates?.mk_case_no,
              rawUpdates?.case_number,
              rawUpdates?.suitNumber,
              rawUpdates?.file_code,
              rawUpdates?.suit_no,
              mirroredMatch?.case_no,
              mirroredMatch?.mk_case_no,
              mirroredMatch?.case_number,
              mirroredMatch?.file_code,
            ]
              .map((v) => String(v || '').trim())
              .filter(Boolean)
          )
        );
        const lookupTokens: string[] = [activeToken];
        const adminTok = await getSuTokenOnce();
        if (adminTok && adminTok !== activeToken) lookupTokens.push(adminTok);

        outerLookup: for (const refVal of candidateRefs) {
          for (const tok of lookupTokens) {
            for (const field of ['case_no', 'file_code']) {
              const found = await pbFindSingleCaseByField(field, refVal, tok);
              if (found?.id) {
                liveCase = found;
                break outerLookup;
              }
            }
          }
        }

        if (!liveCase) {
          // If superuser token is unavailable and a mirrored record exists under a different branch,
          // surface a clear branch/authorization message instead of a generic 404.
          if (!adminTok && mirroredMatch) {
            const mirroredBranch = resolveCanonicalBranch(
              mirroredMatch?.branch_id || mirroredMatch?.branchId,
              mirroredMatch?.assigned_branch ||
                mirroredMatch?.branch_name ||
                mirroredMatch?.branchName ||
                mirroredMatch?.branch
            );
            const actorBranch = resolveCanonicalBranch(
              verifiedUser?.branch_id || verifiedUser?.branchId,
              verifiedUser?.branch_name || verifiedUser?.branchName || verifiedUser?.branch
            );
            if (!actorFlags.isGlobalCaseAdmin && mirroredBranch.id !== actorBranch.id) {
              return {
                handled: true,
                ok: false,
                status: 403,
                error: `Permission Denied: This case belongs to ${mirroredBranch.name}, while your account is assigned to ${actorBranch.name}.`,
              };
            }
          }
          return {
            handled: true,
            ok: false,
            status: 404,
            error:
              'Case record was not found in the central database. It may have been deleted or not yet synced—please refresh the case register.',
          };
        }
      }

      if (pbUnreachable || !liveCase?.id) {
        return {
          handled: true,
          ok: false,
          status: 503,
          error: 'Unable to reach the central case database right now. Please try again in a moment.',
        };
      }

      // Enforce exact case edit permissions against the live database record & requested target branch
      const liveCanonicalBranch = resolveCanonicalBranch(
        liveCase.branch_id || liveCase.branchId,
        liveCase.assigned_branch || liveCase.branch_name || liveCase.branchName || liveCase.branch
      );
      const actorCanonicalBranch = resolveCanonicalBranch(
        verifiedUser.branch_id || verifiedUser.branchId,
        verifiedUser.branch_name || verifiedUser.branchName || verifiedUser.branch
      );
      const hasExplicitBranch = Boolean(
        !isNoteOnlyUpdate &&
          (rawUpdates?.branch_id ||
            rawUpdates?.branchId ||
            rawUpdates?.assigned_branch ||
            rawUpdates?.branch_name ||
            rawUpdates?.branchName ||
            rawUpdates?.branch)
      );
      const targetCanonicalBranch = hasExplicitBranch
        ? resolveCanonicalBranch(
            rawUpdates?.branch_id || rawUpdates?.branchId,
            rawUpdates?.assigned_branch ||
              rawUpdates?.branch_name ||
              rawUpdates?.branchName ||
              rawUpdates?.branch
          )
        : liveCanonicalBranch;

      const enforceKampalaOnly =
        actorFlags.isKampalaOnlyAdmin && !(actorFlags.isMp && isNoteOnlyUpdate);
      if (enforceKampalaOnly) {
        if (liveCanonicalBranch.id !== 'kla-hq' || targetCanonicalBranch.id !== 'kla-hq') {
          return {
            handled: true,
            ok: false,
            status: 403,
            error: 'Forbidden: Editing and updating cases is restricted to the Kampala branch.',
          };
        }
      } else if (!actorFlags.isGlobalCaseAdmin && !(actorFlags.isMp && isNoteOnlyUpdate)) {
        if (
          liveCanonicalBranch.id !== actorCanonicalBranch.id ||
          targetCanonicalBranch.id !== actorCanonicalBranch.id
        ) {
          return {
            handled: true,
            ok: false,
            status: 403,
            error: `Permission Denied: You can only update cases assigned to your branch (${actorCanonicalBranch.name}).`,
          };
        }
      }

      const exactId = String(liveCase.id);
      const pbPayload = buildServerPbCasePatchPayload(
        rawUpdates,
        liveCase,
        verifiedUser,
        isNoteOnlyUpdate,
        actorFlags.isPbRuleSuperAdmin
      );

      // 1. First attempt update directly with the verified user's active PocketBase token
      let patchRes = await pbPatchCaseWithFieldPruning(exactId, activeToken, pbPayload);

      // 2. PocketBase returns HTTP 404 when updateRule rejects the existing record's branch_id
      //    (e.g. legacy blank/mismatched branch_id on the case record, MP cross-branch progressive note,
      //    or a global admin whose user record lacks super_admin flags). Since we have already verified
      //    the user's token and enforced all role/branch permissions above, persist via superuser token
      //    if configured—or surface an explicit branch/permission error instead of raw 404.
      if (!patchRes.ok && (patchRes.status === 404 || patchRes.status === 403)) {
        const adminTok = await getSuTokenOnce();
        if (adminTok) {
          patchRes = await pbPatchCaseWithFieldPruning(exactId, adminTok, pbPayload);
        } else {
          const liveBranchRaw = String(liveCase.branch_id || '').trim() || 'unassigned';
          const userBranchRaw = String(verifiedUser.branch_id || '').trim() || 'unassigned';
          const branchMismatch =
            !actorFlags.isPbRuleSuperAdmin && liveBranchRaw !== userBranchRaw;
          return {
            handled: true,
            ok: false,
            status: 403,
            error: branchMismatch
              ? `Permission Denied: This case's stored branch (${liveBranchRaw}) does not match your account branch (${userBranchRaw}). Please ask a Super Administrator to align the branch assignment.`
              : 'Permission Denied: Your account does not have database write permission for this case.',
          };
        }
      }

      if (!patchRes.ok || !patchRes.data) {
        return {
          handled: true,
          ok: false,
          status: patchRes.status || 400,
          error: formatServerPbError(patchRes, 'Failed to update case record.'),
        };
      }

      upsertMirroredCasesToDb([patchRes.data]);
      return {
        handled: true,
        ok: true,
        status: 200,
        data: patchRes.data,
        source: 'pocketbase',
      };
    },
  })
);

// ==============================================================================
// Mortgages Register API Endpoints (Local Workstation & Cloud Dual-Sync)
// ==============================================================================
function isSuperAdminOnlyBank(bank?: string | null): boolean {
  const clean = String(bank || '').trim().toLowerCase();
  if (!clean) return false;
  return (
    clean === 'i&m bank' ||
    clean === 'i & m bank' ||
    clean === 'im bank' ||
    clean.includes('i&m') ||
    clean.includes('i & m') ||
    clean === 'bank of baroda' ||
    clean === 'baroda' ||
    clean.includes('baroda') ||
    clean === 'kcb' ||
    clean === 'kcb bank' ||
    clean === 'kcb bank uganda' ||
    clean.startsWith('kcb ')
  );
}

function isServerFtbOrOpbBank(bank?: string | null): boolean {
  const clean = String(bank || '').trim().toLowerCase();
  if (!clean) return false;
  return (
    clean === 'ftb' ||
    clean.includes('finance trust') ||
    clean === 'opb' ||
    clean.includes('opportunity bank')
  );
}

function canServerActorAccessMortgageBank(
  actorLike: { isSuperAdmin?: boolean; isEstherJean?: boolean } | null | undefined,
  bank?: string | null
): boolean {
  if (actorLike?.isSuperAdmin) return true;
  if (actorLike?.isEstherJean) return isServerFtbOrOpbBank(bank);
  return !isSuperAdminOnlyBank(bank);
}

const SERVER_ESTHER_JEAN_IDS = new Set(['qqojh8jpybxuvuc']);
const SERVER_ESTHER_JEAN_EMAILS = new Set([
  'esthernahereza@mkadvocates.ug',
  'esther.nahereza@mkadvocates.ug',
  'esther_nahereza@mkadvocates.ug',
  'estherjean@mkadvocates.ug',
  'esther.jean@mkadvocates.ug',
]);

const SERVER_BARBARA_IDS = new Set(['user-finance-admin-barbara', '1pgfmt4bfq9qefx']);
const SERVER_BARBARA_EMAILS = new Set([
  'barbaranyangoma@mkadvocates.ug',
  'barbara.nyangoma@mkadvocates.ug',
  'barbara_nyangoma@mkadvocates.ug',
  'bnyangoma@mkadvocates.ug',
]);

const SERVER_JANET_IDS = new Set(['9851n7czfczppe5']);
const SERVER_JANET_EMAILS = new Set([
  'janetkemigisa@mkadvocates.ug',
  'janet.kemigisa@mkadvocates.ug',
  'janet_kemigisa@mkadvocates.ug',
  'jkemigisa@mkadvocates.ug',
]);

function isServerEstherJeanUser(user: any): boolean {
  if (!user || typeof user !== 'object') return false;
  const rawEmail = String(user.email || '').trim().toLowerCase();
  if (rawEmail === 'infosightug@gmail.com' || rawEmail === 'charlesmuhumuza@mkadvocates.ug') {
    return false;
  }
  const ids = [user.id, user.userId, user.user_id, user.pbUserId]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);
  if (ids.some((id) => SERVER_ESTHER_JEAN_IDS.has(id))) return true;
  if (rawEmail && SERVER_ESTHER_JEAN_EMAILS.has(rawEmail)) return true;
  if (rawEmail) {
    const compact = (rawEmail.split('@')[0] || '').replace(/[._-]+/g, '');
    if (
      compact === 'esthernahereza' ||
      compact === 'naherezaesther' ||
      compact === 'estherjean' ||
      compact === 'jeanesther'
    ) {
      return true;
    }
  }
  const nameTokens = String(user.full_name || user.fullName || user.name || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return nameTokens.includes('esther') && (nameTokens.includes('jean') || nameTokens.includes('nahereza'));
}

function isServerBarbaraUser(user: any): boolean {
  if (!user || typeof user !== 'object') return false;
  const rawEmail = String(user.email || '').trim().toLowerCase();
  if (rawEmail === 'infosightug@gmail.com' || rawEmail === 'charlesmuhumuza@mkadvocates.ug') {
    return false;
  }
  const ids = [user.id, user.userId, user.user_id, user.pbUserId]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);
  if (ids.some((id) => SERVER_BARBARA_IDS.has(id))) return true;
  if (rawEmail && SERVER_BARBARA_EMAILS.has(rawEmail)) return true;
  const nameTokens = String(user.full_name || user.fullName || user.name || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return nameTokens.includes('barbara') && nameTokens.includes('nyangoma');
}

function isServerJanetUser(user: any): boolean {
  if (!user || typeof user !== 'object') return false;
  const rawEmail = String(user.email || '').trim().toLowerCase();
  if (rawEmail === 'infosightug@gmail.com' || rawEmail === 'charlesmuhumuza@mkadvocates.ug') {
    return false;
  }
  const ids = [user.id, user.userId, user.user_id, user.pbUserId]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);
  if (ids.some((id) => SERVER_JANET_IDS.has(id))) return true;
  if (rawEmail && SERVER_JANET_EMAILS.has(rawEmail)) return true;
  const nameTokens = String(user.full_name || user.fullName || user.name || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return nameTokens.includes('janet') && nameTokens.includes('kemigisa');
}

interface VerifiedServerActor {
  bearerToken: string;
  pbUser: any;
  id: string;
  email: string;
  name: string;
  roleId: string;
  role: string;
  roleTitle: string;
  branchId: string;
  branchName: string;
  isSuperAdmin: boolean;
  isManagingPartner: boolean;
  isApprover: boolean;
  isEstherJean: boolean;
  isBarbara: boolean;
  isJanet: boolean;
  hasBuiltInViewAccess: boolean;
  canMutateFtbOrOpb: boolean;
  canMarkMortgageSettled: boolean;
  canReopenSettledMortgage: boolean;
}

async function resolveVerifiedServerActor(
  req: Request,
  db: typeof DEFAULT_DATABASE
): Promise<VerifiedServerActor | null> {
  const bearerToken = extractBearerToken(req);
  if (!bearerToken) return null;
  const pbUser = await pbVerifyUserToken(bearerToken);
  if (!pbUser) return null;

  const pbId = String(pbUser.id || '').trim();
  const pbEmail = String(pbUser.email || '').trim().toLowerCase();
  const matchedDbUser = (db.users || []).find(
    (u: any) =>
      (pbId && (String(u?.id || '').trim() === pbId || String(u?.pbUserId || '').trim() === pbId)) ||
      (pbEmail && String(u?.email || '').trim().toLowerCase() === pbEmail)
  );

  const roleMeta = resolveCanonicalRole(
    pbUser.role_id || pbUser.role || matchedDbUser?.roleId || matchedDbUser?.role,
    pbUser.role_title || matchedDbUser?.roleTitle,
    pbUser.is_super_admin ?? matchedDbUser?.isSuperAdmin,
    pbEmail || matchedDbUser?.email
  );
  const branchMeta = resolveCanonicalBranch(
    pbUser.branch_id || matchedDbUser?.branchId,
    pbUser.branch_name || matchedDbUser?.branchName
  );
  const combinedUser = {
    ...(matchedDbUser || {}),
    ...pbUser,
    id: pbId || matchedDbUser?.id || '',
    email: pbEmail || String(matchedDbUser?.email || '').trim().toLowerCase(),
    name: String(
      pbUser.full_name || pbUser.name || matchedDbUser?.name || pbEmail || 'Staff User'
    ).trim(),
    roleId: roleMeta.roleId,
    role: roleMeta.role,
    roleTitle: roleMeta.roleTitle,
    isSuperAdmin: roleMeta.isSuperAdmin,
  };

  const isSuperAdmin = Boolean(
    roleMeta.isSuperAdmin && pbEmail !== 'charlesmuhumuza@mkadvocates.ug'
  );
  const isManagingPartner = Boolean(
    !isSuperAdmin &&
      (roleMeta.role === 'managing_partner' ||
        roleMeta.roleId === 'role-managing-partner' ||
        pbEmail === 'charlesmuhumuza@mkadvocates.ug')
  );
  const matchedDbUserAny = matchedDbUser as any;
  const isSuspended = Boolean(
    pbUser.is_suspended === true ||
      pbUser.isSuspended === true ||
      matchedDbUserAny?.isSuspended === true ||
      matchedDbUserAny?.is_suspended === true
  );
  const hasApproverFlag = Boolean(
    !isSuspended &&
      (pbUser.is_level1_approver === true ||
        pbUser.isLevel1Approver === true ||
        pbUser.is_level2_approver === true ||
        pbUser.isLevel2Approver === true ||
        pbUser.is_final_approver === true ||
        pbUser.isFinalApprover === true ||
        matchedDbUserAny?.isLevel1Approver === true ||
        matchedDbUserAny?.is_level1_approver === true ||
        matchedDbUserAny?.isLevel2Approver === true ||
        matchedDbUserAny?.is_level2_approver === true ||
        matchedDbUserAny?.isFinalApprover === true ||
        matchedDbUserAny?.is_final_approver === true)
  );
  const isApprover = Boolean(!isSuspended && (isSuperAdmin || isManagingPartner || hasApproverFlag));
  const isEstherJean = isServerEstherJeanUser(combinedUser);
  const isBarbara = isServerBarbaraUser(combinedUser);
  const isJanet = isServerJanetUser(combinedUser);
  const hasBuiltInViewAccess = Boolean(
    isSuperAdmin || isEstherJean || isBarbara || isJanet || isManagingPartner
  );
  const canMutateFtbOrOpb = Boolean(isSuperAdmin || isEstherJean);
  const canReopenSettledMortgage = Boolean(isApprover);
  const canMarkMortgageSettled = Boolean(canMutateFtbOrOpb || canReopenSettledMortgage);

  return {
    bearerToken,
    pbUser,
    id: combinedUser.id,
    email: combinedUser.email,
    name: combinedUser.name,
    roleId: roleMeta.roleId,
    role: roleMeta.role,
    roleTitle: roleMeta.roleTitle || '',
    branchId: branchMeta.id,
    branchName: branchMeta.name,
    isSuperAdmin,
    isManagingPartner,
    isApprover,
    isEstherJean,
    isBarbara,
    isJanet,
    hasBuiltInViewAccess,
    canMutateFtbOrOpb,
    canMarkMortgageSettled,
    canReopenSettledMortgage,
  };
}

// ==============================================================================
// Mortgage View Access Requests (`mortgage_access_requests`)
// Controlled strictly by Super Admin inside Access Roles & Security.
// ==============================================================================
const MORTGAGE_ACCESS_COLLECTION = 'mortgage_access_requests';
let lastPbMortgageAccessSyncAt = 0;

const MORTGAGE_ACCESS_PB_FIELDS = [
  { name: 'user_id', type: 'text', required: true },
  { name: 'user_name', type: 'text', required: false },
  { name: 'user_email', type: 'text', required: true },
  { name: 'user_role', type: 'text', required: false },
  { name: 'user_role_title', type: 'text', required: false },
  { name: 'branch_id', type: 'text', required: false },
  { name: 'branch_name', type: 'text', required: false },
  { name: 'requested_bank', type: 'text', required: false },
  { name: 'requested_branch_id', type: 'text', required: false },
  { name: 'requested_branch_name', type: 'text', required: false },
  { name: 'requested_file', type: 'text', required: false },
  { name: 'approved_banks', type: 'json', required: false },
  {
    name: 'status',
    type: 'select',
    required: true,
    maxSelect: 1,
    values: ['Pending', 'Approved', 'Rejected', 'Revoked'],
  },
  { name: 'reason', type: 'text', required: false },
  { name: 'requested_at', type: 'text', required: false },
  { name: 'reviewed_by_id', type: 'text', required: false },
  { name: 'reviewed_by_name', type: 'text', required: false },
  { name: 'reviewed_by_email', type: 'text', required: false },
  { name: 'reviewed_at', type: 'text', required: false },
  { name: 'review_notes', type: 'text', required: false },
];

const SERVER_GRANTABLE_MORTGAGE_BANKS = [
  'Centenary Bank',
  'Finance Trust',
  'Rushere SACCO',
  'Opportunity Bank',
  'I&M Bank',
  'Bank of Baroda',
  'KCB',
] as const;

const SERVER_LEGACY_DEFAULT_GRANT_BANKS = [
  'Centenary Bank',
  'Finance Trust',
  'Rushere SACCO',
  'Opportunity Bank',
] as const;

function canonicalizeServerMortgageBank(raw?: any): string | null {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return null;
  if (clean === 'centenary' || clean === 'centenary bank' || clean.includes('centenary')) {
    return 'Centenary Bank';
  }
  if (
    clean === 'finance trust' ||
    clean === 'finance trust bank' ||
    clean === 'ftb' ||
    clean === 'finance trust bank (ftb)' ||
    clean.includes('finance trust')
  ) {
    return 'Finance Trust';
  }
  if (clean === 'rushere' || clean === 'rushere sacco' || clean.includes('rushere')) {
    return 'Rushere SACCO';
  }
  if (
    clean === 'opportunity' ||
    clean === 'opportunity bank' ||
    clean === 'opb' ||
    clean === 'opportunity bank (opb)' ||
    clean === 'opportunity bank uganda' ||
    clean.includes('opportunity')
  ) {
    return 'Opportunity Bank';
  }
  if (
    clean === 'i&m' ||
    clean === 'i&m bank' ||
    clean === 'i & m' ||
    clean === 'i & m bank' ||
    clean === 'im bank' ||
    clean.includes('i&m') ||
    clean.includes('i & m')
  ) {
    return 'I&M Bank';
  }
  if (clean === 'baroda' || clean === 'bank of baroda' || clean.includes('baroda')) {
    return 'Bank of Baroda';
  }
  if (clean === 'kcb' || clean === 'kcb bank' || clean === 'kcb bank uganda' || clean.startsWith('kcb ')) {
    return 'KCB';
  }
  return null;
}

function normalizeServerApprovedBanks(raw: any): string[] {
  let items: string[] = [];
  if (Array.isArray(raw)) {
    items = raw.map((x) => String(x || '').trim()).filter(Boolean);
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) {
      if (trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            items = parsed.map((x) => String(x || '').trim()).filter(Boolean);
          }
        } catch {
          items = trimmed.split(/[,;|]+/).map((s) => s.trim()).filter(Boolean);
        }
      } else {
        items = trimmed.split(/[,;|]+/).map((s) => s.trim()).filter(Boolean);
      }
    }
  }
  const seen = new Set<string>();
  for (const item of items) {
    const canonical = canonicalizeServerMortgageBank(item);
    if (canonical) seen.add(canonical);
  }
  return SERVER_GRANTABLE_MORTGAGE_BANKS.filter((b) => seen.has(b));
}

function inferServerSuggestedBanks(rawText?: any): string[] {
  const clean = String(rawText || '').trim().toLowerCase();
  if (!clean) return [];
  const matches = new Set<string>();
  if (clean.includes('centenary') || /\bcent\b/.test(clean)) matches.add('Centenary Bank');
  if (clean.includes('finance trust') || /\bftb\b/.test(clean)) matches.add('Finance Trust');
  if (clean.includes('rushere')) matches.add('Rushere SACCO');
  if (clean.includes('opportunity') || /\bopb\b/.test(clean)) matches.add('Opportunity Bank');
  if (clean.includes('i&m') || clean.includes('i & m') || /\bim bank\b/.test(clean)) matches.add('I&M Bank');
  if (clean.includes('baroda')) matches.add('Bank of Baroda');
  if (/\bkcb\b/.test(clean)) matches.add('KCB');
  return SERVER_GRANTABLE_MORTGAGE_BANKS.filter((b) => matches.has(b));
}

function resolveServerEffectiveApprovedBanks(record: any): string[] {
  if (!record || String(record.status || '').trim() !== 'Approved') return [];
  const explicit = normalizeServerApprovedBanks(record.approved_banks ?? record.approvedBanks);
  if (explicit.length > 0) return explicit;
  const inferred = inferServerSuggestedBanks(record.requested_bank ?? record.requestedBank);
  if (inferred.length > 0) return inferred;
  return [...SERVER_LEGACY_DEFAULT_GRANT_BANKS];
}

function doesServerGrantAllowBank(
  accessInfo: { hasViewAccess: boolean; builtIn: boolean; request: any | null },
  bankName?: any
): boolean {
  if (!accessInfo.hasViewAccess) return false;
  if (accessInfo.builtIn) return true;
  const canonical = canonicalizeServerMortgageBank(bankName);
  if (!canonical) return false;
  const allowed = resolveServerEffectiveApprovedBanks(accessInfo.request);
  return allowed.includes(canonical);
}

const MORTGAGE_ACCESS_PB_RULES = {
  listRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || user_id = @request.auth.id)",
  viewRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || user_id = @request.auth.id)",
  createRule: "@request.auth.id != '' && user_id = @request.auth.id && status = 'Pending'",
  updateRule: "@request.auth.is_super_admin = true || @request.auth.role = 'super_admin'",
  deleteRule: "@request.auth.is_super_admin = true || @request.auth.role = 'super_admin'",
};

function normalizeServerMortgageAccessRecord(raw: any): Record<string, any> {
  const rawStatus = String(raw?.status || 'Pending').trim();
  const status = (['Pending', 'Approved', 'Rejected', 'Revoked'].includes(rawStatus)
    ? rawStatus
    : 'Pending') as 'Pending' | 'Approved' | 'Rejected' | 'Revoked';
  const branchId = String(raw?.branch_id || raw?.branchId || '').trim();
  const branchName = String(raw?.branch_name || raw?.branchName || '').trim();
  const approvedBanks = normalizeServerApprovedBanks(raw?.approved_banks ?? raw?.approvedBanks);
  return {
    id: String(raw?.id || '').trim(),
    user_id: String(raw?.user_id || raw?.userId || '').trim(),
    user_name: String(raw?.user_name || raw?.userName || '').trim(),
    user_email: String(raw?.user_email || raw?.userEmail || '').trim().toLowerCase(),
    user_role: String(raw?.user_role || raw?.userRole || '').trim(),
    user_role_title: String(raw?.user_role_title || raw?.userRoleTitle || '').trim(),
    branch_id: branchId,
    branch_name: branchName,
    requested_bank: String(raw?.requested_bank || raw?.requestedBank || '').trim(),
    requested_branch_id: String(raw?.requested_branch_id || raw?.requestedBranchId || branchId || '').trim(),
    requested_branch_name: String(
      raw?.requested_branch_name || raw?.requestedBranchName || branchName || ''
    ).trim(),
    requested_file: String(raw?.requested_file || raw?.requestedFile || '').trim(),
    approved_banks: approvedBanks,
    status,
    reason: String(raw?.reason || '').trim(),
    requested_at: String(raw?.requested_at || raw?.requestedAt || raw?.created || '').trim(),
    reviewed_by_id: String(raw?.reviewed_by_id || raw?.reviewedById || '').trim(),
    reviewed_by_name: String(raw?.reviewed_by_name || raw?.reviewedByName || '').trim(),
    reviewed_by_email: String(raw?.reviewed_by_email || raw?.reviewedByEmail || '').trim().toLowerCase(),
    reviewed_at: String(raw?.reviewed_at || raw?.reviewedAt || '').trim(),
    review_notes: String(raw?.review_notes || raw?.reviewNotes || '').trim(),
    created: String(raw?.created || raw?.requested_at || '').trim(),
    updated: String(raw?.updated || raw?.reviewed_at || '').trim(),
  };
}

async function bootstrapMortgageAccessRequestsCollection(
  suToken: string,
  options?: { timeoutMs?: number }
): Promise<{
  ok: boolean;
  created?: boolean;
  addedFields: string[];
  rulesUpdated: boolean;
  error?: string;
}> {
  try {
    const timeoutMs = options?.timeoutMs;
    const existingRes = await pbRequest<any>(`/api/collections/${MORTGAGE_ACCESS_COLLECTION}`, {
      method: 'GET',
      token: suToken,
      timeoutMs,
    });

    if (!existingRes.ok && existingRes.status === 404) {
      const createRes = await pbRequest<any>('/api/collections', {
        method: 'POST',
        token: suToken,
        timeoutMs,
        body: {
          name: MORTGAGE_ACCESS_COLLECTION,
          type: 'base',
          ...MORTGAGE_ACCESS_PB_RULES,
          fields: [
            ...MORTGAGE_ACCESS_PB_FIELDS,
            { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
            { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
          ],
          indexes: [
            `CREATE INDEX idx_${MORTGAGE_ACCESS_COLLECTION}_user_id ON ${MORTGAGE_ACCESS_COLLECTION} (user_id)`,
            `CREATE INDEX idx_${MORTGAGE_ACCESS_COLLECTION}_status ON ${MORTGAGE_ACCESS_COLLECTION} (status)`,
          ],
        },
      });
      if (!createRes.ok) {
        return {
          ok: false,
          addedFields: [],
          rulesUpdated: false,
          error: formatServerPbError(createRes, 'Failed to create mortgage_access_requests collection.'),
        };
      }
      return {
        ok: true,
        created: true,
        addedFields: MORTGAGE_ACCESS_PB_FIELDS.map((f) => f.name),
        rulesUpdated: true,
      };
    }

    if (!existingRes.ok || !existingRes.data) {
      return {
        ok: false,
        addedFields: [],
        rulesUpdated: false,
        error: formatServerPbError(existingRes, 'Failed to inspect mortgage_access_requests collection.'),
      };
    }

    const col = existingRes.data;
    const usesV23Fields = Array.isArray(col.fields);
    const currentList: any[] = usesV23Fields
      ? col.fields.map((f: any) => ({ ...f }))
      : Array.isArray(col.schema)
        ? col.schema.map((f: any) => ({ ...f }))
        : [];
    const byName = new Map<string, any>();
    currentList.forEach((f: any) => {
      const nm = String(f?.name || '').trim();
      if (nm) byName.set(nm, f);
    });

    const addedFields: string[] = [];
    for (const fieldDef of MORTGAGE_ACCESS_PB_FIELDS) {
      if (!byName.has(fieldDef.name)) {
        const nextField = usesV23Fields
          ? { ...fieldDef }
          : {
              name: fieldDef.name,
              type: fieldDef.type,
              required: Boolean(fieldDef.required),
              options:
                fieldDef.type === 'select'
                  ? { maxSelect: fieldDef.maxSelect ?? 1, values: fieldDef.values ?? [] }
                  : {},
            };
        currentList.push(nextField);
        byName.set(fieldDef.name, nextField);
        addedFields.push(fieldDef.name);
      }
    }

    if (usesV23Fields) {
      const createdField = byName.get('created') || { name: 'created', type: 'autodate', onCreate: true, onUpdate: false };
      const updatedField = byName.get('updated') || { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true };
      const withoutAutodates = currentList.filter((f: any) => f?.name !== 'created' && f?.name !== 'updated');
      currentList.length = 0;
      currentList.push(...withoutAutodates, createdField, updatedField);
    }

    const patchBody: Record<string, any> = usesV23Fields
      ? { fields: currentList }
      : { schema: currentList };
    let rulesUpdated = false;
    (Object.keys(MORTGAGE_ACCESS_PB_RULES) as Array<keyof typeof MORTGAGE_ACCESS_PB_RULES>).forEach((rk) => {
      if (String(col[rk] ?? '') !== String(MORTGAGE_ACCESS_PB_RULES[rk])) {
        patchBody[rk] = MORTGAGE_ACCESS_PB_RULES[rk];
        rulesUpdated = true;
      }
    });

    if (addedFields.length === 0 && !rulesUpdated) {
      return { ok: true, addedFields: [], rulesUpdated: false };
    }

    const patchRes = await pbRequest<any>(
      `/api/collections/${encodeURIComponent(col.id || MORTGAGE_ACCESS_COLLECTION)}`,
      { method: 'PATCH', token: suToken, body: patchBody, timeoutMs }
    );
    if (!patchRes.ok) {
      return {
        ok: false,
        addedFields: [],
        rulesUpdated: false,
        error: formatServerPbError(patchRes, 'Failed to update mortgage_access_requests schema.'),
      };
    }
    return { ok: true, addedFields, rulesUpdated };
  } catch (err: any) {
    return {
      ok: false,
      addedFields: [],
      rulesUpdated: false,
      error: err?.message || 'Failed to sync mortgage_access_requests schema.',
    };
  }
}

async function syncServerMortgageAccessRequestsFromPb(force = false): Promise<any[]> {
  const db = readDatabase();
  const existing: any[] = Array.isArray((db as any).mortgage_access_requests)
    ? (db as any).mortgage_access_requests.map(normalizeServerMortgageAccessRecord)
    : [];
  const isStale = Date.now() - lastPbMortgageAccessSyncAt > 15000;
  if (!force && !isStale && existing.length > 0) {
    return existing;
  }

  const suToken = await getPbSuperuserToken();
  if (!suToken) {
    return existing;
  }

  const pbItems = await pbListCollection<any>(MORTGAGE_ACCESS_COLLECTION, suToken, {
    sort: '-created',
    perPage: '200',
  }).catch(() => []);
  lastPbMortgageAccessSyncAt = Date.now();

  if (pbItems.length === 0) {
    return existing;
  }

  const byId = new Map<string, any>();
  pbItems.forEach((row) => {
    const norm = normalizeServerMortgageAccessRecord(row);
    if (norm.id) byId.set(norm.id, norm);
  });
  existing.forEach((row) => {
    const norm = normalizeServerMortgageAccessRecord(row);
    if (norm.id && !byId.has(norm.id) && !isValidPbRecordIdServer(norm.id)) {
      byId.set(norm.id, norm);
    }
  });
  const merged = Array.from(byId.values()).sort((a, b) =>
    String(b.requested_at || b.created || '').localeCompare(String(a.requested_at || a.created || ''))
  );
  (db as any).mortgage_access_requests = merged;
  writeDatabase(db);
  return merged;
}

function findLatestMortgageAccessRecordForActor(list: any[], actor: { id: string; email: string }) {
  const actorIdLower = String(actor.id || '').trim().toLowerCase();
  const actorEmailLower = String(actor.email || '').trim().toLowerCase();
  const matching = list
    .map(normalizeServerMortgageAccessRecord)
    .filter(
      (r) =>
        (actorIdLower && String(r.user_id || '').trim().toLowerCase() === actorIdLower) ||
        (actorEmailLower && String(r.user_email || '').trim().toLowerCase() === actorEmailLower)
    )
    .sort((a, b) =>
      String(b.reviewed_at || b.requested_at || b.created || '').localeCompare(
        String(a.reviewed_at || a.requested_at || a.created || '')
      )
    );
  const approved = matching.find((r) => r.status === 'Approved');
  return approved || matching[0] || null;
}

async function hasServerApprovedMortgageViewAccess(
  actor: VerifiedServerActor
): Promise<{ hasViewAccess: boolean; builtIn: boolean; request: any | null }> {
  if (actor.hasBuiltInViewAccess) {
    return { hasViewAccess: true, builtIn: true, request: null };
  }
  const list = await syncServerMortgageAccessRequestsFromPb(false);
  const matched = findLatestMortgageAccessRecordForActor(list, actor);
  if (matched?.status === 'Approved') {
    return { hasViewAccess: true, builtIn: false, request: matched };
  }
  // Perform one forced check in case Super Admin just approved on another node
  const freshList = await syncServerMortgageAccessRequestsFromPb(true);
  const freshMatch = findLatestMortgageAccessRecordForActor(freshList, actor);
  return {
    hasViewAccess: freshMatch?.status === 'Approved',
    builtIn: false,
    request: freshMatch,
  };
}

app.get('/api/mortgage-access-requests/me', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const actor = await resolveVerifiedServerActor(req, db);
    if (!actor) {
      return res.status(401).json({
        success: false,
        hasViewAccess: false,
        builtIn: false,
        error: 'Authentication required.',
      });
    }
    const statusInfo = await hasServerApprovedMortgageViewAccess(actor);
    return res.json({
      success: true,
      hasViewAccess: statusInfo.hasViewAccess,
      builtIn: statusInfo.builtIn,
      canMutateFtbOrOpb: actor.canMutateFtbOrOpb,
      request: statusInfo.request,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      hasViewAccess: false,
      builtIn: false,
      error: err?.message || 'Failed to verify mortgage access.',
    });
  }
});

app.get('/api/mortgage-access-requests', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const actor = await resolveVerifiedServerActor(req, db);
    if (!actor) {
      return res.status(401).json({ success: false, data: [], error: 'Authentication required.' });
    }
    if (!actor.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        data: [],
        error: 'Forbidden: Only Super Admin can manage Mortgage View Access requests.',
      });
    }
    const list = await syncServerMortgageAccessRequestsFromPb(true);
    return res.json({ success: true, data: list });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      data: [],
      error: err?.message || 'Failed to load mortgage access requests.',
    });
  }
});

app.post('/api/mortgage-access-requests', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const actor = await resolveVerifiedServerActor(req, db);
    if (!actor) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }

    if (actor.hasBuiltInViewAccess) {
      return res.json({
        success: true,
        alreadyAuthorized: true,
        hasViewAccess: true,
        message: 'You already have built-in view access to Mortgages.',
      });
    }

    const requestedBank = String(
      req.body?.requested_bank ?? req.body?.requestedBank ?? ''
    )
      .trim()
      .slice(0, 160);
    const requestedFile = String(
      req.body?.requested_file ?? req.body?.requestedFile ?? ''
    )
      .trim()
      .slice(0, 240);
    const suppliedBranchId = String(
      req.body?.requested_branch_id ??
        req.body?.requestedBranchId ??
        req.body?.branch_id ??
        req.body?.branchId ??
        ''
    ).trim();
    const suppliedBranchName = String(
      req.body?.requested_branch_name ??
        req.body?.requestedBranchName ??
        req.body?.firm_branch_station ??
        req.body?.branch_name ??
        req.body?.branchName ??
        ''
    ).trim();
    const reason = String(req.body?.reason || '').trim().slice(0, 1000);

    if (!requestedBank) {
      return res.status(400).json({
        success: false,
        error: 'Please enter the Bank you want to view.',
      });
    }

    if (suppliedBranchId || suppliedBranchName) {
      const actorBranchKey = resolveKnownServerMkOfficeKey(actor.branchId, actor.branchName);
      const suppliedBranchKey = resolveKnownServerMkOfficeKey(suppliedBranchId, suppliedBranchName);
      const branchMismatchByKey = Boolean(
        actorBranchKey && suppliedBranchKey && actorBranchKey !== suppliedBranchKey
      );
      const branchMismatchByUnknownId = Boolean(
        !suppliedBranchKey &&
          suppliedBranchId &&
          actor.branchId &&
          suppliedBranchId.toLowerCase() !== actor.branchId.toLowerCase()
      );
      const branchMismatchByUnknownName = Boolean(
        !suppliedBranchKey &&
          suppliedBranchName &&
          actor.branchName &&
          suppliedBranchName.toLowerCase() !== actor.branchName.toLowerCase()
      );
      if (branchMismatchByKey || branchMismatchByUnknownId || branchMismatchByUnknownName) {
        return res.status(403).json({
          success: false,
          error: `Branch restriction: You can only request view access for your assigned firm branch (${actor.branchName}).`,
        });
      }
    }

    const currentList = await syncServerMortgageAccessRequestsFromPb(true);
    const existing = findLatestMortgageAccessRecordForActor(currentList, actor);

    if (existing?.status === 'Approved') {
      return res.json({
        success: true,
        alreadyAuthorized: true,
        hasViewAccess: true,
        data: existing,
        message: 'Your view access to Mortgages has already been approved.',
      });
    }

    const suToken = await getPbSuperuserToken();
    const nowIso = new Date().toISOString();

    if (existing?.status === 'Pending' && existing.id) {
      const updated = normalizeServerMortgageAccessRecord({
        ...existing,
        requested_bank: requestedBank,
        requested_branch_id: actor.branchId,
        requested_branch_name: actor.branchName,
        requested_file: requestedFile,
        reason: reason || existing.reason,
        requested_at: nowIso,
      });
      if (suToken && isValidPbRecordIdServer(existing.id)) {
        await pbRequest(
          `/api/collections/${MORTGAGE_ACCESS_COLLECTION}/records/${encodeURIComponent(existing.id)}`,
          {
            method: 'PATCH',
            token: suToken,
            body: {
              requested_bank: requestedBank,
              requested_branch_id: actor.branchId,
              requested_branch_name: actor.branchName,
              requested_file: requestedFile,
              reason: updated.reason,
              requested_at: nowIso,
            },
          }
        ).catch(() => null);
      }
      const latestDb = readDatabase();
      const items: any[] = Array.isArray((latestDb as any).mortgage_access_requests)
        ? (latestDb as any).mortgage_access_requests
        : [];
      (latestDb as any).mortgage_access_requests = items.map((r) =>
        String(r?.id) === String(existing.id) ? updated : r
      );
      writeDatabase(latestDb);
      return res.json({
        success: true,
        data: updated,
        message: 'Your pending Mortgages view-access request has been updated for authorization review.',
      });
    }

    const payload = {
      user_id: actor.id,
      user_name: actor.name,
      user_email: actor.email,
      user_role: actor.role,
      user_role_title: actor.roleTitle,
      branch_id: actor.branchId,
      branch_name: actor.branchName,
      requested_bank: requestedBank,
      requested_branch_id: actor.branchId,
      requested_branch_name: actor.branchName,
      requested_file: requestedFile,
      approved_banks: [] as string[],
      status: 'Pending',
      reason,
      requested_at: nowIso,
      reviewed_by_id: '',
      reviewed_by_name: '',
      reviewed_by_email: '',
      reviewed_at: '',
      review_notes: '',
    };

    let createdRecord = normalizeServerMortgageAccessRecord({
      id: `mar-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ...payload,
    });

    if (suToken) {
      await bootstrapMortgageAccessRequestsCollection(suToken).catch(() => null);
      const pbRes = await pbRequest<any>(`/api/collections/${MORTGAGE_ACCESS_COLLECTION}/records`, {
        method: 'POST',
        token: suToken,
        body: payload,
      });
      if (pbRes.ok && pbRes.data?.id) {
        createdRecord = normalizeServerMortgageAccessRecord(pbRes.data);
      }
    }

    const latestDb = readDatabase();
    const items: any[] = Array.isArray((latestDb as any).mortgage_access_requests)
      ? (latestDb as any).mortgage_access_requests
      : [];
    (latestDb as any).mortgage_access_requests = [createdRecord, ...items];
    writeDatabase(latestDb);
    lastPbMortgageAccessSyncAt = Date.now();

    return res.json({
      success: true,
      data: createdRecord,
      message: 'Your view access request has been submitted for authorization review.',
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to submit mortgage access request.',
    });
  }
});

app.patch('/api/mortgage-access-requests/:id', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const actor = await resolveVerifiedServerActor(req, db);
    if (!actor) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    if (!actor.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Only Super Admin can approve, reject, or revoke Mortgage view access.',
      });
    }

    const { id } = req.params;
    const requestedStatus = String(req.body?.status || '').trim();
    if (!['Approved', 'Rejected', 'Revoked'].includes(requestedStatus)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid status. Must be Approved, Rejected, or Revoked.',
      });
    }
    const reviewNotes = String(req.body?.review_notes || req.body?.reviewNotes || '').trim().slice(0, 1000);
    const list = await syncServerMortgageAccessRequestsFromPb(true);
    const existing = list.find((r) => String(r.id) === String(id));
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Mortgage access request not found.' });
    }

    const nowIso = new Date().toISOString();
    const hasExplicitBanks =
      req.body?.approved_banks !== undefined || req.body?.approvedBanks !== undefined;
    let nextApprovedBanks = normalizeServerApprovedBanks(existing.approved_banks);
    if (requestedStatus === 'Approved') {
      nextApprovedBanks = hasExplicitBanks
        ? normalizeServerApprovedBanks(req.body?.approved_banks ?? req.body?.approvedBanks)
        : resolveServerEffectiveApprovedBanks({ ...existing, status: 'Approved' });
      if (nextApprovedBanks.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'Please select at least one Bank to grant view access to before approving.',
        });
      }
    } else if (hasExplicitBanks) {
      nextApprovedBanks = normalizeServerApprovedBanks(
        req.body?.approved_banks ?? req.body?.approvedBanks
      );
    }

    const updatedRecord = normalizeServerMortgageAccessRecord({
      ...existing,
      approved_banks: nextApprovedBanks,
      status: requestedStatus,
      reviewed_by_id: actor.id,
      reviewed_by_name: actor.name,
      reviewed_by_email: actor.email,
      reviewed_at: nowIso,
      review_notes: reviewNotes,
    });

    const suToken = await getPbSuperuserToken();
    if (suToken && isValidPbRecordIdServer(existing.id)) {
      await bootstrapMortgageAccessRequestsCollection(suToken).catch(() => null);
      await pbRequest(
        `/api/collections/${MORTGAGE_ACCESS_COLLECTION}/records/${encodeURIComponent(existing.id)}`,
        {
          method: 'PATCH',
          token: suToken,
          body: {
            approved_banks: nextApprovedBanks,
            status: requestedStatus,
            reviewed_by_id: actor.id,
            reviewed_by_name: actor.name,
            reviewed_by_email: actor.email,
            reviewed_at: nowIso,
            review_notes: reviewNotes,
          },
        }
      ).catch(() => null);
    }

    const latestDb = readDatabase();
    const items: any[] = Array.isArray((latestDb as any).mortgage_access_requests)
      ? (latestDb as any).mortgage_access_requests
      : [];
    const foundIdx = items.findIndex((r) => String(r?.id) === String(existing.id));
    if (foundIdx >= 0) {
      items[foundIdx] = updatedRecord;
    } else {
      items.unshift(updatedRecord);
    }
    (latestDb as any).mortgage_access_requests = items;
    writeDatabase(latestDb);
    lastPbMortgageAccessSyncAt = Date.now();

    return res.json({
      success: true,
      data: updatedRecord,
      message:
        requestedStatus === 'Approved'
          ? `View-only Mortgages access granted to ${updatedRecord.user_name || updatedRecord.user_email} for ${nextApprovedBanks.join(', ')}.`
          : `Request marked as ${requestedStatus}.`,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to update mortgage access request.',
    });
  }
});

app.post('/api/mortgage-access-requests/grant', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const actor = await resolveVerifiedServerActor(req, db);
    if (!actor) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    if (!actor.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Only Super Admin can grant Mortgage view access.',
      });
    }

    const targetId = String(req.body?.user_id || req.body?.userId || '').trim();
    const targetEmail = String(req.body?.user_email || req.body?.userEmail || '').trim().toLowerCase();
    const targetName = String(req.body?.user_name || req.body?.userName || '').trim();
    if (!targetId && !targetEmail) {
      return res.status(400).json({ success: false, error: 'Target user ID or email is required.' });
    }

    const approvedBanks = normalizeServerApprovedBanks(
      req.body?.approved_banks ?? req.body?.approvedBanks ?? req.body?.requested_bank ?? req.body?.requestedBank
    );
    if (approvedBanks.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Please select at least one Bank to grant view access to.',
      });
    }

    const nowIso = new Date().toISOString();
    const reviewNotes = String(req.body?.review_notes || 'Granted view-only access by Super Admin.').trim();
    const list = await syncServerMortgageAccessRequestsFromPb(true);
    const existing = findLatestMortgageAccessRecordForActor(list, { id: targetId, email: targetEmail });
    const suToken = await getPbSuperuserToken();

    if (existing) {
      const updated = normalizeServerMortgageAccessRecord({
        ...existing,
        requested_bank: String(req.body?.requested_bank || existing.requested_bank || approvedBanks.join(', ')).trim(),
        approved_banks: approvedBanks,
        status: 'Approved',
        reviewed_by_id: actor.id,
        reviewed_by_name: actor.name,
        reviewed_by_email: actor.email,
        reviewed_at: nowIso,
        review_notes: reviewNotes,
      });
      if (suToken && isValidPbRecordIdServer(existing.id)) {
        await bootstrapMortgageAccessRequestsCollection(suToken).catch(() => null);
        await pbRequest(
          `/api/collections/${MORTGAGE_ACCESS_COLLECTION}/records/${encodeURIComponent(existing.id)}`,
          {
            method: 'PATCH',
            token: suToken,
            body: {
              requested_bank: updated.requested_bank,
              approved_banks: approvedBanks,
              status: 'Approved',
              reviewed_by_id: actor.id,
              reviewed_by_name: actor.name,
              reviewed_by_email: actor.email,
              reviewed_at: nowIso,
              review_notes: reviewNotes,
            },
          }
        ).catch(() => null);
      }
      const latestDb = readDatabase();
      const items: any[] = Array.isArray((latestDb as any).mortgage_access_requests)
        ? (latestDb as any).mortgage_access_requests
        : [];
      const foundIdx = items.findIndex((r) => String(r?.id) === String(existing.id));
      if (foundIdx >= 0) items[foundIdx] = updated;
      else items.unshift(updated);
      (latestDb as any).mortgage_access_requests = items;
      writeDatabase(latestDb);
      return res.json({ success: true, data: updated });
    }

    const targetBranch = resolveCanonicalBranch(
      String(req.body?.requested_branch_id || req.body?.branch_id || '').trim(),
      String(req.body?.requested_branch_name || req.body?.branch_name || '').trim()
    );
    const payload = {
      user_id: targetId || targetEmail,
      user_name: targetName || targetEmail,
      user_email: targetEmail || targetId,
      user_role: String(req.body?.user_role || '').trim(),
      user_role_title: String(req.body?.user_role_title || '').trim(),
      branch_id: targetBranch.id,
      branch_name: targetBranch.name,
      requested_bank: String(req.body?.requested_bank || approvedBanks.join(', ')).trim(),
      requested_branch_id: targetBranch.id,
      requested_branch_name: targetBranch.name,
      requested_file: String(req.body?.requested_file || '').trim(),
      approved_banks: approvedBanks,
      status: 'Approved',
      reason: 'Direct view-only access grant by Super Admin',
      requested_at: nowIso,
      reviewed_by_id: actor.id,
      reviewed_by_name: actor.name,
      reviewed_by_email: actor.email,
      reviewed_at: nowIso,
      review_notes: reviewNotes,
    };

    let created = normalizeServerMortgageAccessRecord({
      id: `mar-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ...payload,
    });
    if (suToken) {
      await bootstrapMortgageAccessRequestsCollection(suToken).catch(() => null);
      const pbRes = await pbRequest<any>(`/api/collections/${MORTGAGE_ACCESS_COLLECTION}/records`, {
        method: 'POST',
        token: suToken,
        body: payload,
      });
      if (pbRes.ok && pbRes.data?.id) {
        created = normalizeServerMortgageAccessRecord(pbRes.data);
      }
    }

    const latestDb = readDatabase();
    const items: any[] = Array.isArray((latestDb as any).mortgage_access_requests)
      ? (latestDb as any).mortgage_access_requests
      : [];
    (latestDb as any).mortgage_access_requests = [created, ...items];
    writeDatabase(latestDb);
    return res.json({ success: true, data: created });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to grant mortgage view access.',
    });
  }
});

let lastPbMortgagesSyncAt = 0;

function isValidPbRecordIdServer(id?: any): boolean {
  const clean = String(id || '').trim();
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (
    lower.startsWith('mort-') ||
    lower.startsWith('mc-') ||
    lower.startsWith('ftb-') ||
    lower.startsWith('opb-') ||
    lower.startsWith('local-') ||
    lower.startsWith('temp-')
  ) {
    return false;
  }
  return /^[a-z0-9]{15}$/i.test(clean);
}

function normalizeServerDateValue(val?: any): string {
  if (!val) return '';
  const str = String(val).trim();
  if (!str) return '';
  const isoMatch = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return '';
}

function parseServerMortgageMetadata(rawMeta: any): Record<string, any> {
  if (!rawMeta) return {};
  if (typeof rawMeta === 'object' && !Array.isArray(rawMeta)) return rawMeta;
  if (typeof rawMeta === 'string') {
    try {
      const parsed = JSON.parse(rawMeta);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeServerMortgageStatus(rawStatus?: any, hasDateOfReturn?: boolean): string {
  const trimmed = String(rawStatus ?? '').trim();
  if (!trimmed) return hasDateOfReturn ? 'Completed' : 'Active';
  const lower = trimmed.toLowerCase();
  if (lower === 'active / processing' || lower === 'active/processing' || lower === 'active') return 'Active';
  if (lower === 'processing' || lower === 'in progress' || lower === 'in_progress') return 'Processing';
  if (lower === 'completed / cleared' || lower === 'completed/cleared' || lower === 'completed' || lower === 'cleared') return 'Completed';
  if (lower === 'released / discharged' || lower === 'released/discharged' || lower === 'discharged' || lower === 'released') return 'Discharged';
  if (lower === 'pending') return 'Pending';
  if (lower === 'pending valuation' || lower === 'pending_valuation') return 'Pending Valuation';
  if (lower === 'under preparation' || lower === 'under_preparation') return 'Under Preparation';
  if (lower === 'sent for registration' || lower === 'sent_for_registration') return 'Sent for Registration';
  if (lower === 'registered' || lower === 'registered (custody safe)') return 'Registered';
  if (lower === 'pending release' || lower === 'pending_release') return 'Pending Release';
  if (lower === 'on hold' || lower === 'on_hold') return 'On Hold';
  if (lower === 'closed') return 'Completed';
  if (trimmed.includes('/')) {
    const firstPart = trimmed
      .split('/')
      .map((part) => part.trim())
      .find(Boolean);
    if (firstPart) return normalizeServerMortgageStatus(firstPart, hasDateOfReturn);
  }
  return trimmed;
}

function resolveServerMortgageNo(r: any): string {
  return String(
    r?.mortgage_no ??
      r?.mortgageNo ??
      r?.rim_no ??
      r?.rimNo ??
      r?.file_number ??
      r?.fileNumber ??
      r?.facility_reference ??
      r?.customer_cif ??
      r?.baroda_account_no ??
      r?.sanction_letter_ref ??
      r?.panel_instruction_no ??
      r?.kcb_customer_id ??
      r?.instrument_number ??
      r?.title_no ??
      ''
  ).trim();
}

function buildServerStatusFallbackQueue(requestedStatus?: string): string[] {
  const normalized = normalizeServerMortgageStatus(requestedStatus);
  const lower = normalized.toLowerCase();
  let preferred: string[];
  if (lower === 'completed' || lower === 'cleared' || lower === 'closed') {
    preferred = ['Completed', 'completed', 'Cleared', 'cleared', 'Closed', 'closed', 'Registered', 'registered', 'Active', 'active'];
  } else if (lower === 'discharged' || lower === 'released') {
    preferred = ['Discharged', 'discharged', 'Released', 'released', 'Completed', 'completed', 'Closed', 'closed', 'Active', 'active'];
  } else if (lower.includes('pending')) {
    preferred = ['Pending', 'pending', 'Processing', 'processing', 'In Progress', 'in_progress', 'Active', 'active'];
  } else if (lower === 'on hold') {
    preferred = ['On Hold', 'on_hold', 'Pending', 'pending', 'Active', 'active'];
  } else if (lower === 'registered') {
    preferred = ['Registered', 'registered', 'Completed', 'completed', 'Active', 'active'];
  } else if (lower === 'processing' || lower === 'under preparation' || lower === 'sent for registration') {
    preferred = ['Processing', 'processing', 'In Progress', 'in_progress', 'Active', 'active', 'Pending', 'pending'];
  } else {
    preferred = ['Active', 'active', 'Processing', 'processing', 'In Progress', 'in_progress', 'Pending', 'pending'];
  }

  const allDefaults = [
    'Active',
    'active',
    'Processing',
    'processing',
    'Pending',
    'pending',
    'In Progress',
    'in_progress',
    'Registered',
    'registered',
    'Completed',
    'completed',
    'Discharged',
    'discharged',
    'On Hold',
    'on_hold',
    'Closed',
    'closed',
  ];

  const seen = new Set<string>();
  const initialVal = String(requestedStatus || '').trim();
  const queue: string[] = [];
  for (const candidate of [...preferred, ...allDefaults]) {
    if (candidate === initialVal) continue;
    if (!seen.has(candidate)) {
      seen.add(candidate);
      queue.push(candidate);
    }
  }
  return queue;
}

function normalizeServerPbMortgageRecord(rawRow: any, fallbackBankName = 'Centenary Bank'): Record<string, any> {
  const meta = parseServerMortgageMetadata(rawRow?.metadata);
  const bankSpecific = {
    ...(meta?.bank_specific_data && typeof meta.bank_specific_data === 'object' ? meta.bank_specific_data : {}),
    ...(rawRow?.bank_specific_data && typeof rawRow.bank_specific_data === 'object' ? rawRow.bank_specific_data : {}),
  };
  const merged: Record<string, any> = {
    ...bankSpecific,
    ...meta,
    ...rawRow,
  };
  if (
    meta.status &&
    ['active', 'pending', 'in_progress', 'completed', 'processing', 'registered', 'discharged', 'on_hold', 'closed', 'Active'].includes(
      String(rawRow?.status || '')
    )
  ) {
    merged.status = meta.status;
  }
  const targetBank = merged.client_bank_name || merged.bank_name || fallbackBankName;
  const clientName = merged.client_name || merged.mortgagor_name || merged.borrower_name || merged.name || '';
  const bankBranch = String(
    merged.bank_branch_station ??
      merged.bankBranchStation ??
      merged.bank_branch ??
      merged.client_branch_location ??
      merged.branch ??
      ''
  ).trim();
  const firmBranch = String(
    merged.firm_branch_station || merged.firmBranchStation || merged.branch_name || merged.branchName || ''
  ).trim();
  const loanAmount =
    Number(merged.loan_amount ?? 0) > 0
      ? Number(merged.loan_amount)
      : Number(merged.facility_amount ?? meta.loan_amount ?? 0);
  const dateOfReceipt =
    merged.date_of_receipt ||
    (merged.instruction_date ? normalizeServerDateValue(merged.instruction_date) : null) ||
    null;
  const recordYear =
    Number(merged.record_year || meta.record_year) ||
    (dateOfReceipt ? parseInt(String(dateOfReceipt).slice(0, 4), 10) : 0) ||
    (merged.created ? new Date(merged.created).getFullYear() : 0) ||
    new Date().getFullYear();

  const resolvedMortgageNo = resolveServerMortgageNo(merged);
  const resolvedStatus = normalizeServerMortgageStatus(merged.status, Boolean(merged.date_of_return));

  return {
    ...merged,
    client_bank_name: targetBank,
    bank_name: targetBank,
    client_name: clientName,
    mortgagor_name: clientName,
    borrower_name: clientName,
    name: merged.name || clientName,
    bank_branch_station: bankBranch,
    bank_branch: bankBranch,
    client_branch_location: bankBranch,
    branch: bankBranch,
    firm_branch_station: firmBranch,
    branch_name: firmBranch,
    branch_id: String(merged.branch_id || merged.branchId || '').trim(),
    mortgage_no: resolvedMortgageNo,
    rim_no: String(merged.rim_no || resolvedMortgageNo || merged.file_number || merged.title_no || '').trim(),
    file_number: String(merged.file_number || resolvedMortgageNo || merged.rim_no || merged.title_no || '').trim(),
    property_description: String(merged.property_description || merged.description || merged.title_no || '').trim(),
    description: String(merged.description || merged.property_description || merged.title_no || '').trim(),
    loan_amount: loanAmount,
    facility_amount: loanAmount,
    date_of_receipt: dateOfReceipt,
    record_year: recordYear,
    month_sheet: String(merged.month_sheet || '').trim(),
    comments: String(merged.comments || merged.notes || '').trim(),
    status: resolvedStatus,
    created_at: merged.created_at || merged.created,
    updated_at: merged.updated_at || merged.updated,
  };
}

function buildServerPbMortgagePayload(r: any): Record<string, any> {
  const normalized = normalizeServerPbMortgageRecord(r, r?.bank_name || r?.client_bank_name || 'Centenary Bank');
  const isCentenary = String(normalized.bank_name || '').trim().toLowerCase() === 'centenary bank';
  const dateOfReceipt =
    normalizeServerDateValue(normalized.date_of_receipt || normalized.instruction_date) ||
    new Date().toISOString().slice(0, 10);
  const statusVal = normalizeServerMortgageStatus(normalized.status, Boolean(normalized.date_of_return));
  const stageVal = String(normalized.stage || normalized.perfection_stage || statusVal).trim();
  const mortgageNo = resolveServerMortgageNo(normalized);
  const borrowerName = String(normalized.borrower_name || normalized.client_name || normalized.mortgagor_name || '').trim();

  const metadata: Record<string, any> = {
    ...normalized,
    borrower_name: borrowerName,
    client_name: borrowerName,
    mortgagor_name: borrowerName,
    mortgage_no: mortgageNo,
    rim_no: String(normalized.rim_no || mortgageNo).trim(),
    file_number: String(normalized.file_number || mortgageNo).trim(),
    status: statusVal,
  };
  delete metadata.id;
  delete metadata.collectionId;
  delete metadata.collectionName;
  delete metadata.metadata;
  delete metadata._clientCloudSaved;
  delete metadata._rowIndex;
  delete metadata._hasUuid;

  return {
    bank_name: normalized.bank_name,
    client_bank_name: normalized.client_bank_name,
    borrower_name: borrowerName,
    mortgage_no: mortgageNo,
    bank_branch: normalized.bank_branch_station || '',
    branch: normalized.bank_branch_station || '',
    branch_name: isCentenary ? '' : normalized.firm_branch_station || '',
    branch_id: isCentenary ? '' : normalized.branch_id || '',
    facility_amount: Number(normalized.loan_amount || 0),
    currency: String(normalized.currency || 'UGX').trim() || 'UGX',
    instruction_date: dateOfReceipt ? `${dateOfReceipt} 00:00:00.000Z` : '',
    title_no: String(normalized.title_no || normalized.title_deed_no || mortgageNo || '').trim(),
    stage: stageVal,
    status: statusVal,
    notes: String(normalized.comments || normalized.notes || '').trim(),
    metadata,
  };
}

async function pbWriteMortgageWithFieldPruning(
  method: 'POST' | 'PATCH',
  endpoint: string,
  userToken: string,
  superuserToken: string | null,
  body: Record<string, any>
): Promise<{ ok: boolean; status: number; data: any | null; error?: string }> {
  const attemptWithToken = async (token: string) => {
    let attemptBody: Record<string, any> = { ...body };
    const statusFallbackQueue = buildServerStatusFallbackQueue(attemptBody.status);
    let statusFallbackIdx = 0;

    let res = await pbRequest<any>(endpoint, { method, token, body: attemptBody });
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (res.ok || res.status !== 400 || !res.data?.data || typeof res.data.data !== 'object') {
        break;
      }
      const rejectedFields = Object.keys(res.data.data);
      if (rejectedFields.length === 0) break;
      let changed = false;
      const pruned = { ...attemptBody };
      for (const field of rejectedFields) {
        if (field === 'status') {
          if (statusFallbackIdx < statusFallbackQueue.length) {
            pruned.status = statusFallbackQueue[statusFallbackIdx++];
            changed = true;
          } else if ('status' in pruned) {
            delete pruned.status;
            changed = true;
          }
        } else if (
          field === 'instruction_date' &&
          typeof pruned.instruction_date === 'string' &&
          pruned.instruction_date.includes('T')
        ) {
          pruned.instruction_date = pruned.instruction_date.replace('T', ' ');
          changed = true;
        } else if (
          field !== 'borrower_name' &&
          field !== 'mortgage_no' &&
          field !== 'metadata' &&
          field in pruned
        ) {
          delete pruned[field];
          changed = true;
        }
      }
      if (!changed) break;
      attemptBody = pruned;
      res = await pbRequest<any>(endpoint, { method, token, body: attemptBody });
    }
    return res;
  };

  let res: { ok: boolean; status: number; data: any | null; error?: string };
  if (userToken) {
    res = await attemptWithToken(userToken);
    if (res.ok) return res;
    if (superuserToken && (res.status === 401 || res.status === 403 || res.status === 404)) {
      const suRes = await attemptWithToken(superuserToken);
      if (suRes.ok) return suRes;
      return suRes;
    }
    return res;
  }

  if (superuserToken) {
    return await attemptWithToken(superuserToken);
  }

  // Last attempt without auth header (if collection createRule is open)
  return await attemptWithToken('');
}

let isMortgagesBgSyncInFlight = false;

async function syncServerMortgagesFromPb(options: {
  bearerToken?: string;
  targetBank?: string;
}): Promise<any[] | null> {
  const suToken = await getPbSuperuserToken();
  const effectiveToken = suToken || options.bearerToken || undefined;
  const bankLower = String(options.targetBank || '').trim().toLowerCase();
  const isCentenaryTarget =
    !bankLower || bankLower === 'centenary' || bankLower === 'centenary bank';
  const mcFilter =
    bankLower && !isCentenaryTarget
      ? `(bank_name~"${bankLower.replace(/"/g, '\\"')}" || client_bank_name~"${bankLower.replace(/"/g, '\\"')}")`
      : bankLower
      ? '(bank_name~"Centenary" || client_bank_name~"Centenary")'
      : undefined;

  const [pbMortgages, pbCentenary] = await Promise.all([
    pbListCollection<any>('mortgage_cases', effectiveToken, {
      sort: '-created',
      perPage: '150',
      ...(mcFilter ? { filter: mcFilter } : {}),
    }).catch(() => []),
    isCentenaryTarget
      ? pbListCollection<any>('centenary_mortgage_cases', effectiveToken, {
          sort: '-created',
          perPage: '150',
        }).catch(() => [])
      : Promise.resolve([]),
  ]);

  const allPb = [
    ...pbMortgages.map((m: any) => normalizeServerPbMortgageRecord(m)),
    ...pbCentenary.map((m: any) => normalizeServerPbMortgageRecord(m, 'Centenary Bank')),
  ];
  lastPbMortgagesSyncAt = Date.now();
  if (allPb.length === 0) return null;

  const latestDb = readDatabase();
  const existingRecords: any[] = Array.isArray((latestDb as any).mortgages)
    ? (latestDb as any).mortgages.map((m: any) => normalizeServerPbMortgageRecord(m))
    : [];
  const byId = new Map<string, any>();
  existingRecords.forEach((m: any) => {
    const mid = String(m?.id || '').trim();
    if (mid) byId.set(mid, m);
  });
  allPb.forEach((m: any) => {
    const mid = String(m?.id || '').trim();
    if (mid) {
      const existing = byId.get(mid) || {};
      byId.set(mid, normalizeServerPbMortgageRecord({ ...existing, ...m }, m.bank_name));
    }
  });
  const merged = Array.from(byId.values());
  (latestDb as any).mortgages = merged;
  writeDatabase(latestDb);
  return merged;
}

app.get('/api/mortgages', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const bearerToken = extractBearerToken(req);
    const verifiedPbActor = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
    const verifiedRoleMeta = verifiedPbActor
      ? resolveCanonicalRole(
          verifiedPbActor.role_id || verifiedPbActor.role,
          verifiedPbActor.role_title,
          verifiedPbActor.is_super_admin,
          verifiedPbActor.email
        )
      : null;
    const isVerifiedSuperAdmin = Boolean(verifiedRoleMeta?.isSuperAdmin);

    let records: any[] = Array.isArray((db as any).mortgages)
      ? (db as any).mortgages.map((m: any) => normalizeServerPbMortgageRecord(m))
      : [];
    const forcePbSync = String(req.query.sync || '') === '1';
    const isSyncStale = Date.now() - lastPbMortgagesSyncAt > 60000;
    const targetBankQuery = String(req.query.client_bank_name || '').trim();

    if (records.length === 0 || forcePbSync) {
      const synced = await syncServerMortgagesFromPb({
        bearerToken,
        targetBank: targetBankQuery,
      });
      if (synced) records = synced;
    } else if (isSyncStale && !isMortgagesBgSyncInFlight) {
      isMortgagesBgSyncInFlight = true;
      void syncServerMortgagesFromPb({
        bearerToken,
        targetBank: targetBankQuery,
      }).finally(() => {
        isMortgagesBgSyncInFlight = false;
      });
    }

    const verifiedMortgageViewer = bearerToken ? await resolveVerifiedServerActor(req, db) : null;
    const requestActor = resolveRequestActor(req, db);
    const effectiveIsSuperAdmin = Boolean(
      isVerifiedSuperAdmin || verifiedMortgageViewer?.isSuperAdmin || (!bearerToken && requestActor.isSuperAdmin)
    );
    const effectiveIsEstherJean = Boolean(
      !effectiveIsSuperAdmin &&
        (verifiedMortgageViewer?.isEstherJean ||
          (verifiedPbActor && isServerEstherJeanUser(verifiedPbActor)) ||
          requestActor.isEstherJean)
    );

    const accessInfo = verifiedMortgageViewer
      ? await hasServerApprovedMortgageViewAccess(verifiedMortgageViewer)
      : { hasViewAccess: false, builtIn: false, request: null };
    const isBranchScopedViewer = Boolean(
      verifiedMortgageViewer &&
        !effectiveIsSuperAdmin &&
        !verifiedMortgageViewer.hasBuiltInViewAccess
    );
    if (isBranchScopedViewer) {
      if (!accessInfo.hasViewAccess) {
        records = [];
      } else {
        records = records.filter(
          (m) =>
            doesServerRecordMatchBranch(
              m,
              verifiedMortgageViewer!.branchId,
              verifiedMortgageViewer!.branchName
            ) &&
            doesServerGrantAllowBank(accessInfo, m?.client_bank_name || m?.bank_name)
        );
      }
    } else if (!effectiveIsSuperAdmin) {
      records = records.filter((m) =>
        canServerActorAccessMortgageBank(
          { isSuperAdmin: false, isEstherJean: effectiveIsEstherJean },
          m?.client_bank_name || m?.bank_name
        )
      );
      if (!accessInfo.hasViewAccess) {
        records = records.filter(
          (m) => !isServerFtbOrOpbBank(m?.client_bank_name || m?.bank_name)
        );
      }
    }

    const { record_year, client_bank_name, search, month, branch, status, department, lawyerId, branch_id } = req.query;
    if (record_year) {
      records = records.filter((m) => !m.record_year || String(m.record_year) === String(record_year));
    }
    if (client_bank_name) {
      const targetBank = String(client_bank_name).trim().toLowerCase();
      records = records.filter((m) => {
        const cb = String(m.client_bank_name || '').trim().toLowerCase();
        const bn = String(m.bank_name || '').trim().toLowerCase();
        return cb === targetBank || bn === targetBank || cb.includes(targetBank) || bn.includes(targetBank);
      });
    }
    if (!isBranchScopedViewer && branch_id && String(branch_id).trim() && String(branch_id).trim().toLowerCase() !== 'all') {
      const targetBranchId = String(branch_id).trim().toLowerCase();
      records = records.filter((m) => {
        const mbId = String(m.branch_id || '').trim().toLowerCase();
        return !mbId || mbId === targetBranchId;
      });
    }
    if (search && String(search).trim()) {
      const q = String(search).trim().toLowerCase();
      records = records.filter((m) =>
        [
          m.client_name,
          m.mortgagor_name,
          m.borrower_name,
          m.rim_no,
          m.file_number,
          m.mortgage_no,
          m.title_deed_no,
          m.property_description,
          m.bank_branch_station,
          m.bank_branch,
          m.client_branch_location,
          m.branch,
          m.firm_branch_station,
          m.branch_name,
          m.month_sheet,
          m.source_sheet,
          m.department,
          m.assigned_lawyer_name,
          m.comments,
          m.customer_cif,
          m.facility_reference,
          m.baroda_account_no,
          m.sanction_letter_ref,
          m.ura_prn,
          m.kcb_customer_id,
          m.panel_instruction_no,
          m.instrument_number,
        ].some((v) => String(v || '').toLowerCase().includes(q))
      );
    }
    if (month && String(month).trim()) {
      const targetFull = String(month).trim().toLowerCase();
      const targetShort = targetFull.slice(0, 3);
      records = records.filter((m) => {
        const ms = String(m.month_sheet || '').trim().toLowerCase();
        const ss = String(m.source_sheet || '').trim().toLowerCase();
        return ms === targetFull || ms === targetShort || ss === targetFull || ss === targetShort || ss.includes(targetFull);
      });
    }
    if (branch && String(branch).trim() && String(branch).trim().toUpperCase() !== 'ALL') {
      const targetBr = String(branch).trim().toLowerCase();
      records = records.filter((m) => {
        const brText = `${m.bank_branch_station || ''} ${m.bank_branch || ''} ${m.client_branch_location || ''} ${m.branch || ''} ${m.firm_branch_station || ''} ${m.branch_name || ''}`.toLowerCase();
        return brText.includes(targetBr);
      });
    }
    if (status && String(status).trim() && String(status).trim().toUpperCase() !== 'ALL') {
      const targetSt = String(status).trim().toLowerCase();
      records = records.filter((m) => String(m.status || '').toLowerCase() === targetSt || String(m.status || '').toLowerCase().includes(targetSt));
    }
    if (department && String(department).trim() && String(department).trim().toUpperCase() !== 'ALL') {
      const targetDept = String(department).trim();
      records = records.filter((m) => String(m.department || '') === targetDept);
    }
    if (lawyerId && String(lawyerId).trim() && String(lawyerId).trim().toUpperCase() !== 'ALL') {
      const targetLawyer = String(lawyerId).trim();
      records = records.filter((m) => String(m.assigned_lawyer_id || '') === targetLawyer);
    }

    records.sort((a: any, b: any) => {
      const dateDiff = String(b.date_of_receipt || '').localeCompare(String(a.date_of_receipt || ''));
      if (dateDiff !== 0) return dateDiff;
      return String(b.created_at || b.created || '').localeCompare(String(a.created_at || a.created || ''));
    });

    const branchSet = new Set<string>();
    const summary = records.reduce(
      (acc, row: any) => {
        acc.totalCount += 1;
        acc.totalLoan += Number(row.loan_amount || 0);
        acc.totalDisbursements += Number(row.total_disbursements || 0);
        acc.totalLegalFees += Number(row.legal_fees || 0);
        acc.totalVat += Number(row.vat_18 ?? row.vat ?? 0);
        acc.totalGrandTotal += Number(row.grand_total || 0);
        const bankBr = String(row.bank_branch_station || row.bank_branch || row.client_branch_location || row.branch || '').trim();
        const firmBr = String(row.firm_branch_station || row.branch_name || '').trim();
        if (bankBr && bankBr !== '-') branchSet.add(bankBr);
        if (firmBr && firmBr !== '-') branchSet.add(firmBr);
        return acc;
      },
      {
        totalCount: 0,
        totalLoan: 0,
        totalDisbursements: 0,
        totalLegalFees: 0,
        totalVat: 0,
        totalGrandTotal: 0,
        branches: [] as string[],
      }
    );
    summary.branches = Array.from(branchSet).sort((a, b) => a.localeCompare(b));

    const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
    if (hasPagination) {
      const safePage = Math.max(1, Math.floor(Number(req.query.page) || 1));
      const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(req.query.limit) || 25)));
      const from = (safePage - 1) * safeLimit;
      const paged = records.slice(from, from + safeLimit);
      return res.json({
        success: true,
        data: paged,
        total: records.length,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.max(1, Math.ceil(records.length / safeLimit)),
        summary,
      });
    }

    res.json({
      success: true,
      data: records,
      total: records.length,
      summary,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message, data: [] });
  }
});

const IMPORT_MORTGAGES_AUTHORIZED_EMAILS = ['phionaadoch@mkadvocates.ug'];

function isExplicitMortgageImportEmail(email?: string | null): boolean {
  const clean = String(email || '').trim().toLowerCase();
  return IMPORT_MORTGAGES_AUTHORIZED_EMAILS.includes(clean);
}

function resolveRequestActor(req: Request, db: typeof DEFAULT_DATABASE) {
  let tokenPayload: any = null;
  const authHeader = String(req.headers.authorization || (req.headers as any)['Authorization'] || '');
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (token && token.split('.').length === 3) {
    try {
      tokenPayload = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString('utf-8'));
    } catch {}
  }

  const hdrId = String(req.headers['x-user-id'] || tokenPayload?.id || tokenPayload?.sub || '').trim();
  const hdrEmail = String(req.headers['x-user-email'] || tokenPayload?.email || '').trim().toLowerCase();
  const hdrName = String(
    req.headers['x-user-name'] || tokenPayload?.name || tokenPayload?.user_metadata?.name || ''
  ).trim();
  const hdrRole = String(req.headers['x-user-role'] || tokenPayload?.user_metadata?.role_id || tokenPayload?.user_metadata?.role || '').trim();
  const hdrBranch = String(req.headers['x-user-branch-id'] || tokenPayload?.user_metadata?.branch_id || '').trim();

  const matchedDbUser = (db.users || []).find(
    (u: any) =>
      (hdrId && (u.id === hdrId || u.pbUserId === hdrId)) ||
      (hdrEmail && String(u.email || '').trim().toLowerCase() === hdrEmail)
  );

  const hasActor = Boolean(hdrId || hdrEmail || hdrName || hdrRole || hdrBranch || matchedDbUser);
  const actorEmail = hdrEmail || String(matchedDbUser?.email || '').toLowerCase();
  const actorName = hdrName || String(matchedDbUser?.name || '').trim();
  const roleMeta = resolveCanonicalRole(
    matchedDbUser?.roleId || matchedDbUser?.role || hdrRole,
    matchedDbUser?.roleTitle,
    matchedDbUser?.isSuperAdmin,
    actorEmail
  );
  const branchMeta = resolveCanonicalBranch(
    matchedDbUser?.branchId || hdrBranch,
    matchedDbUser?.branchName
  );
  const matchedRole = (db.roles || []).find((r: any) => r.id === roleMeta.roleId);
  const canImportMortgages = Boolean(
    roleMeta.isSuperAdmin ||
      isExplicitMortgageImportEmail(actorEmail) ||
      matchedDbUser?.can_import_mortgages ||
      matchedDbUser?.canImportMortgages ||
      matchedRole?.permissions?.can_import_mortgages ||
      (matchedRole?.permissions as any)?.canImportMortgages ||
      tokenPayload?.user_metadata?.can_import_mortgages ||
      tokenPayload?.user_metadata?.canImportMortgages
  );

  const isEstherJean = Boolean(
    !roleMeta.isSuperAdmin &&
      isServerEstherJeanUser({
        ...(matchedDbUser || {}),
        id: hdrId || matchedDbUser?.id || '',
        email: actorEmail,
        name: actorName,
      })
  );
  return {
    hasActor,
    id: hdrId || matchedDbUser?.id || '',
    name: actorName,
    email: actorEmail,
    roleId: roleMeta.roleId,
    role: roleMeta.role,
    roleTitle: roleMeta.roleTitle || matchedDbUser?.roleTitle || '',
    isSuperAdmin: roleMeta.isSuperAdmin,
    isEstherJean,
    canImportMortgages,
    hasMatchedDbUser: Boolean(matchedDbUser),
    branchId: branchMeta.id,
    branchName: branchMeta.name,
  };
}

function getRecordBranchId(record: any): string | null {
  if (!record) return null;
  const rawFirmId = String(record.branch_id || record.branchId || '').trim();
  const rawFirmName = String(
    record.firm_branch_station || record.firmBranchStation || record.branch_name || record.branchName || ''
  ).trim();
  if (rawFirmId || rawFirmName) {
    return resolveCanonicalBranch(rawFirmId, rawFirmName).id;
  }
  const bankLower = String(record.bank_name || record.client_bank_name || '').trim().toLowerCase();
  if (bankLower === 'centenary bank') {
    return null;
  }
  // Legacy fallback only when no firm branch columns exist
  const legacyName = String(record.branch || record.client_branch_location || '').trim();
  if (!legacyName) return null;
  return resolveCanonicalBranch('', legacyName).id;
}

function doesServerRecordMatchBranch(
  record: any,
  branchId?: string,
  branchName?: string
): boolean {
  if (!record) return false;
  const targetBranch = resolveCanonicalBranch(branchId, branchName);
  const targetKey = resolveKnownServerMkOfficeKey(targetBranch.id, targetBranch.name);
  const recId = String(record?.branch_id || record?.branchId || '').trim();
  const recFirmName = String(
    record?.firm_branch_station ||
      record?.firmBranchStation ||
      record?.branch_name ||
      record?.branchName ||
      ''
  ).trim();
  if (!recId && !recFirmName) {
    return false;
  }
  const recKey = resolveKnownServerMkOfficeKey(recId, recFirmName);
  if (targetKey && recKey) {
    return targetKey === recKey;
  }
  const cleanTargetId = String(targetBranch.id || '').trim().toLowerCase();
  const cleanTargetName = String(targetBranch.name || '').trim().toLowerCase();
  const cleanRecId = recId.toLowerCase();
  const cleanRecName = recFirmName.toLowerCase();
  return Boolean(
    (cleanTargetId && cleanRecId && cleanTargetId === cleanRecId) ||
      (cleanTargetName && cleanRecName && cleanTargetName === cleanRecName)
  );
}

function canActorModifyMortgage(actor: ReturnType<typeof resolveRequestActor>, record: any): boolean {
  if (!actor.hasActor || actor.isSuperAdmin) return true;
  if (!actor.isEstherJean && !isServerBarbaraUser(actor) && !isServerJanetUser(actor) && actor.role !== 'managing_partner' && actor.roleId !== 'role-managing-partner') {
    return false;
  }
  const bankRaw = record?.bank_name || record?.client_bank_name;
  if (isServerFtbOrOpbBank(bankRaw)) {
    return isServerEstherJeanUser(actor);
  }
  const bankLower = String(bankRaw || '').trim().toLowerCase();
  const hasFirmBranch = Boolean(
    String(record?.branch_id || record?.branchId || record?.firm_branch_station || record?.firmBranchStation || record?.branch_name || record?.branchName || '').trim()
  );
  if (bankLower === 'centenary bank' && !hasFirmBranch) {
    return actor.roleId !== 'role-clerk' && actor.role !== 'clerk';
  }
  const recordBranchId = getRecordBranchId(record);
  if (!recordBranchId) return false;
  return recordBranchId === actor.branchId;
}

app.post('/api/mortgages', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const actor = resolveRequestActor(req, db);
    const bearerToken = extractBearerToken(req);
    const currentList: any[] = (db as any).mortgages || [];
    const payload = { ...(req.body || {}) };
    const clientCloudSaved = Boolean(payload._clientCloudSaved);
    delete payload._clientCloudSaved;

    const targetBank = payload.client_bank_name || payload.bank_name || 'Centenary Bank';
    if (isServerFtbOrOpbBank(targetBank)) {
      const verified = await resolveVerifiedServerActor(req, db);
      if (!verified) {
        return res.status(401).json({ success: false, error: 'Authentication required.' });
      }
      if (!verified.canMutateFtbOrOpb) {
        return res.status(403).json({
          success: false,
          error:
            'Permission Denied: Only Super Admin or Esther Jean is permitted to create, edit, or delete Finance Trust Bank or Opportunity Bank mortgage records.',
        });
      }
    }
    if (actor.hasActor && !canServerActorAccessMortgageBank(actor, targetBank)) {
      return res.status(403).json({
        success: false,
        error: actor.isEstherJean
          ? 'Restricted: Your account is authorized only for Finance Trust Bank and Opportunity Bank.'
          : 'Restricted: This lending institution (I&M Bank, Bank of Baroda, KCB) is currently limited to Super Admin access.',
      });
    }
    if (
      actor.hasActor &&
      !actor.isSuperAdmin &&
      !actor.isEstherJean &&
      !isServerBarbaraUser(actor) &&
      !isServerJanetUser(actor) &&
      actor.role !== 'managing_partner' &&
      actor.roleId !== 'role-managing-partner'
    ) {
      return res.status(403).json({
        success: false,
        error:
          'View-only access: Granted mortgage access does not permit creating or modifying mortgage records.',
      });
    }
    const isCentenary = String(targetBank).trim().toLowerCase() === 'centenary bank';

    // 1. Firm Branch Station (MK Advocates Office) - omitted for Centenary Bank
    const rawFirmBranchId = isCentenary ? '' : String(payload.branch_id || payload.branchId || '').trim();
    const rawFirmBranchName = isCentenary
      ? ''
      : String(
          payload.firm_branch_station || payload.firmBranchStation || payload.branch_name || payload.branchName || ''
        ).trim();

    let resolvedFirmBranch: { id: string; name: string };
    if (isCentenary) {
      resolvedFirmBranch = { id: '', name: '' };
    } else if (!rawFirmBranchId && !rawFirmBranchName) {
      resolvedFirmBranch = actor.hasActor
        ? { id: actor.branchId, name: actor.branchName }
        : { id: 'kla-hq', name: 'Kampala Central (Head Office)' };
    } else {
      resolvedFirmBranch = resolveCanonicalBranch(rawFirmBranchId, rawFirmBranchName);
    }

    if (!isCentenary && actor.hasActor && !actor.isSuperAdmin && resolvedFirmBranch.id !== actor.branchId) {
      return res.status(403).json({
        success: false,
        error: `Branch restriction: You can only create mortgage files assigned to ${actor.branchName}.`,
      });
    }

    // 2. Bank Branch Station (Lending Bank Handling Branch, e.g. Centenary Bank Kamwenge Branch)
    const rawBankBranch = String(
      payload.bank_branch_station ??
        payload.bankBranchStation ??
        payload.bank_branch ??
        payload.client_branch_location ??
        payload.branch ??
        ''
    ).trim();

    let id = payload.id || `mort-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const clientName = String(
      payload.borrower_name || payload.client_name || payload.mortgagor_name || payload.name || ''
    ).trim();
    const mortgageNo = resolveServerMortgageNo(payload);
    const missingFields: string[] = [];
    if (!clientName) missingFields.push('borrower_name: Cannot be blank.');
    if (!mortgageNo) missingFields.push('mortgage_no: Cannot be blank.');
    if (missingFields.length > 0) {
      return res.status(400).json({
        success: false,
        error: missingFields.join(' '),
      });
    }

    const firmBranchLabel = isCentenary ? '' : rawFirmBranchName || resolvedFirmBranch.name;
    const normalizedStatus = normalizeServerMortgageStatus(payload.status, Boolean(payload.date_of_return));

    let newRecord: Record<string, any> = {
      ...payload,
      id,
      client_bank_name: targetBank,
      bank_name: targetBank,
      client_name: clientName,
      mortgagor_name: clientName,
      borrower_name: clientName,
      mortgage_no: mortgageNo,
      rim_no: String(payload.rim_no || mortgageNo).trim(),
      file_number: String(payload.file_number || mortgageNo).trim(),
      status: normalizedStatus,
      bank_branch_station: rawBankBranch,
      bank_branch: rawBankBranch,
      client_branch_location: rawBankBranch,
      branch: rawBankBranch,
      firm_branch_station: firmBranchLabel,
      branch_id: isCentenary ? '' : resolvedFirmBranch.id,
      branch_name: firmBranchLabel,
      created_at: payload.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    // Mirror to PocketBase `mortgage_cases` if not already saved directly by client
    let cloudSaved = clientCloudSaved && isValidPbRecordIdServer(id);
    let cloudError: string | undefined;
    if (!cloudSaved) {
      const verifiedSessionActor = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
      const suToken = verifiedSessionActor ? await getPbSuperuserToken() : null;
      const pbBody = buildServerPbMortgagePayload(newRecord);
      const isExistingPbId = isValidPbRecordIdServer(id);
      let pbRes = isExistingPbId
        ? await pbWriteMortgageWithFieldPruning(
            'PATCH',
            `/api/collections/mortgage_cases/records/${encodeURIComponent(id)}`,
            bearerToken,
            suToken,
            pbBody
          )
        : await pbWriteMortgageWithFieldPruning(
            'POST',
            '/api/collections/mortgage_cases/records',
            bearerToken,
            suToken,
            pbBody
          );
      if (!pbRes.ok && isExistingPbId && pbRes.status === 404) {
        pbRes = await pbWriteMortgageWithFieldPruning(
          'POST',
          '/api/collections/mortgage_cases/records',
          bearerToken,
          suToken,
          pbBody
        );
      }
      if (pbRes.ok && pbRes.data?.id) {
        id = String(pbRes.data.id);
        newRecord = normalizeServerPbMortgageRecord({ ...newRecord, ...pbRes.data, id }, targetBank);
        cloudSaved = true;
      } else if (!pbRes.ok) {
        cloudError = formatServerPbError(pbRes, 'Central database write failed.');
      }
    }

    // Check if record already exists by ID
    const existingIndex = currentList.findIndex((m) => m.id === id);
    if (existingIndex >= 0) {
      if (!canActorModifyMortgage(actor, currentList[existingIndex])) {
        return res.status(403).json({
          success: false,
          error: `View-only access: This mortgage file belongs to another branch. You may only modify files assigned to ${actor.branchName}.`,
        });
      }
      currentList[existingIndex] = { ...currentList[existingIndex], ...newRecord };
    } else {
      currentList.unshift(newRecord);
    }

    (db as any).mortgages = currentList;
    writeDatabase(db);
    lastPbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      data: newRecord,
      cloudSaved,
      cloudError,
      message: cloudSaved
        ? 'Mortgage record saved and synced to central database.'
        : 'Mortgage record saved to server register.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.put('/api/mortgages/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const updates = { ...(req.body || {}) };
    delete updates._clientCloudSaved;
    const db = readDatabase();
    const actor = resolveRequestActor(req, db);
    const bearerToken = extractBearerToken(req);
    const currentList: any[] = (db as any).mortgages || [];

    const index = currentList.findIndex((m) => String(m.id) === String(id));
    if (index === -1) {
      return res.status(404).json({ success: false, error: 'Mortgage file not found' });
    }

    const existing = currentList[index];
    if (
      isServerFtbOrOpbBank(existing?.client_bank_name || existing?.bank_name) ||
      isServerFtbOrOpbBank(updates.client_bank_name || updates.bank_name)
    ) {
      const verified = await resolveVerifiedServerActor(req, db);
      if (!verified) {
        return res.status(401).json({ success: false, error: 'Authentication required.' });
      }
      if (!verified.canMutateFtbOrOpb) {
        return res.status(403).json({
          success: false,
          error:
            'Permission Denied: Only Super Admin or Esther Jean is permitted to edit Finance Trust Bank or Opportunity Bank mortgage records.',
        });
      }
    }
    if (
      actor.hasActor &&
      (!canServerActorAccessMortgageBank(actor, existing?.client_bank_name || existing?.bank_name) ||
        (Boolean(updates.client_bank_name || updates.bank_name) &&
          !canServerActorAccessMortgageBank(actor, updates.client_bank_name || updates.bank_name)))
    ) {
      return res.status(403).json({
        success: false,
        error: actor.isEstherJean
          ? 'Restricted: Your account is authorized only for Finance Trust Bank and Opportunity Bank.'
          : 'Restricted: This lending institution (I&M Bank, Bank of Baroda, KCB) is currently limited to Super Admin access.',
      });
    }
    if (!canActorModifyMortgage(actor, existing)) {
      return res.status(403).json({
        success: false,
        error: `View-only access: You can only edit mortgage files strictly belonging to ${actor.branchName}.`,
      });
    }

    // Bank Branch Station updates never overwrite firm_branch_station / branch_id / branch_name
    if (
      updates.bank_branch_station !== undefined ||
      updates.bankBranchStation !== undefined ||
      updates.bank_branch !== undefined ||
      updates.client_branch_location !== undefined ||
      updates.branch !== undefined
    ) {
      const bankBr = String(
        updates.bank_branch_station ??
          updates.bankBranchStation ??
          updates.bank_branch ??
          updates.client_branch_location ??
          updates.branch ??
          ''
      ).trim();
      updates.bank_branch_station = bankBr;
      updates.bank_branch = bankBr;
      updates.client_branch_location = bankBr;
      updates.branch = bankBr;
    }

    // Firm Branch Station updates only check/update firm branch fields
    const incomingFirmBranchId = String(updates.branch_id || updates.branchId || '').trim();
    const incomingFirmBranchName = String(
      updates.firm_branch_station || updates.firmBranchStation || updates.branch_name || updates.branchName || ''
    ).trim();
    if (incomingFirmBranchId || incomingFirmBranchName) {
      const targetFirmBranch = resolveCanonicalBranch(incomingFirmBranchId, incomingFirmBranchName);
      if (actor.hasActor && !actor.isSuperAdmin && targetFirmBranch.id !== actor.branchId) {
        return res.status(403).json({
          success: false,
          error: `Cross-branch transfer is restricted. You cannot reassign this file away from ${actor.branchName}.`,
        });
      }
      updates.branch_id = targetFirmBranch.id;
      updates.firm_branch_station = incomingFirmBranchName || targetFirmBranch.name;
      updates.branch_name = incomingFirmBranchName || targetFirmBranch.name;
    }

    const updatedMerged = {
      ...existing,
      ...updates,
      updated_at: new Date().toISOString(),
    };
    currentList[index] = updatedMerged;

    // Best-effort sync to PocketBase `mortgage_cases`
    let cloudSaved = false;
    if (isValidPbRecordIdServer(id)) {
      const verifiedSessionActor = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
      const suToken = verifiedSessionActor ? await getPbSuperuserToken() : null;
      const pbRes = await pbWriteMortgageWithFieldPruning(
        'PATCH',
        `/api/collections/mortgage_cases/records/${encodeURIComponent(id)}`,
        bearerToken,
        suToken,
        buildServerPbMortgagePayload(updatedMerged)
      );
      if (pbRes.ok) cloudSaved = true;
    }

    (db as any).mortgages = currentList;
    writeDatabase(db);
    lastPbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      data: currentList[index],
      cloudSaved,
      message: 'Mortgage record updated successfully.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/mortgages/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const db = readDatabase();
    const actor = resolveRequestActor(req, db);
    const bearerToken = extractBearerToken(req);
    const currentList: any[] = (db as any).mortgages || [];

    const target = currentList.find((m) => String(m.id) === String(id));
    if (target && isServerFtbOrOpbBank(target?.client_bank_name || target?.bank_name)) {
      const verified = await resolveVerifiedServerActor(req, db);
      if (!verified) {
        return res.status(401).json({ success: false, error: 'Authentication required.' });
      }
      if (!verified.canMutateFtbOrOpb) {
        return res.status(403).json({
          success: false,
          error:
            'Permission Denied: Only Super Admin or Esther Jean is permitted to delete Finance Trust Bank or Opportunity Bank mortgage records.',
        });
      }
    }
    if (
      target &&
      actor.hasActor &&
      !canServerActorAccessMortgageBank(actor, target?.client_bank_name || target?.bank_name)
    ) {
      return res.status(403).json({
        success: false,
        error: actor.isEstherJean
          ? 'Restricted: Your account is authorized only for Finance Trust Bank and Opportunity Bank.'
          : 'Restricted: This lending institution (I&M Bank, Bank of Baroda, KCB) is currently limited to Super Admin access.',
      });
    }
    if (target && !canActorModifyMortgage(actor, target)) {
      return res.status(403).json({
        success: false,
        error: `View-only access: You can only delete mortgage files strictly belonging to ${actor.branchName}.`,
      });
    }

    if (isValidPbRecordIdServer(id)) {
      const verifiedSessionActor = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
      const suToken = verifiedSessionActor ? await getPbSuperuserToken() : null;
      const delToken = bearerToken || suToken || '';
      const delRes = await pbRequest(`/api/collections/mortgage_cases/records/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        token: delToken,
      });
      if (!delRes.ok && suToken && delToken !== suToken && (delRes.status === 401 || delRes.status === 403 || delRes.status === 404)) {
        await pbRequest(`/api/collections/mortgage_cases/records/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          token: suToken,
        });
      }
    }

    const filtered = currentList.filter((m) => String(m.id) !== String(id));
    (db as any).mortgages = filtered;
    writeDatabase(db);
    lastPbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      message: 'Mortgage record deleted successfully.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Bulk batch insert endpoint for mortgages (persists authoritatively to PocketBase `mortgage_cases` & firm_database.json)
app.post('/api/mortgages/batch', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const actor = resolveRequestActor(req, db);
    let isAuthorizedForImport = Boolean(actor.hasActor && (actor.isSuperAdmin || actor.canImportMortgages));

    // Verify authoritative PocketBase user record when bearer token or actor identity is provided
    const bearerToken = extractBearerToken(req);
    let verifiedPbImporter: any = null;
    if (actor.hasActor && (bearerToken || actor.id || actor.email)) {
      try {
        let prof: any = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
        if (prof) verifiedPbImporter = prof;
        if (!prof && actor.email && bearerToken) {
          const items = await pbListCollection<any>('users', bearerToken, {
            filter: `email="${escapePbFilter(actor.email)}"`,
          });
          if (items[0]) prof = items[0];
        }
        if (prof) {
          const profRoleMeta = resolveCanonicalRole(
            prof.role_id || prof.role,
            prof.role_title,
            prof.is_super_admin,
            prof.email || actor.email
          );
          const matchedRole = (db.roles || []).find((r: any) => r.id === profRoleMeta.roleId);
          const matchedDbUser = (db.users || []).find(
            (u: any) =>
              (actor.id && u.id === actor.id) ||
              (actor.email && String(u.email || '').trim().toLowerCase() === actor.email)
          );
          isAuthorizedForImport = Boolean(
            profRoleMeta.isSuperAdmin ||
              isExplicitMortgageImportEmail(prof.email || actor.email) ||
              prof.can_import_mortgages === true ||
              matchedDbUser?.can_import_mortgages === true ||
              matchedDbUser?.canImportMortgages === true ||
              matchedRole?.permissions?.can_import_mortgages === true ||
              (matchedRole?.permissions as any)?.canImportMortgages === true
          );
        }
      } catch (authCheckErr) {
        console.warn('[POST /api/mortgages/batch] RBAC verification notice:', authCheckErr);
      }
    }

    if (!actor.hasActor || !isAuthorizedForImport) {
      return res.status(403).json({
        success: false,
        error:
          'Forbidden: Bulk mortgage import requires a Super Admin role or explicit can_import_mortgages permission.',
      });
    }

    const { records, bank_name } = req.body;
    if (!Array.isArray(records) || records.length === 0) {
      return res.status(400).json({ success: false, error: 'Records array is required' });
    }
    if (
      isServerFtbOrOpbBank(bank_name) ||
      records.some((r: any) => isServerFtbOrOpbBank(r?.bank_name || r?.client_bank_name))
    ) {
      const verified = await resolveVerifiedServerActor(req, db);
      if (!verified || !verified.canMutateFtbOrOpb) {
        return res.status(403).json({
          success: false,
          error:
            'Permission Denied: Only Super Admin or Esther Jean is permitted to import Finance Trust Bank or Opportunity Bank mortgage records.',
        });
      }
    }
    if (
      !canServerActorAccessMortgageBank(actor, bank_name) ||
      records.some((r: any) => !canServerActorAccessMortgageBank(actor, r?.bank_name || r?.client_bank_name))
    ) {
      return res.status(403).json({
        success: false,
        error: actor.isEstherJean
          ? 'Restricted: Your account is authorized only for Finance Trust Bank and Opportunity Bank.'
          : 'Restricted: Bulk importing into I&M Bank, Bank of Baroda, or KCB is currently limited to Super Admin users.',
      });
    }

    const currentMortgages: any[] = (db as any).mortgages || [];
    const centenaryCases: any[] = (db as any).centenary_mortgage_cases || [];
    const suToken = verifiedPbImporter ? await getPbSuperuserToken() : null;

    const now = new Date().toISOString();
    const normalizedNewMortgages: any[] = [];
    const normalizedCentenary: any[] = [];
    let pbSavedCount = 0;
    let pbFailedCount = 0;
    const pbErrors: Array<{ rowIndex: number; clientName: string; error: string }> = [];

    for (let idx = 0; idx < records.length; idx += 1) {
      const r = records[idx] || {};
      const rowIndex = Number(r._rowIndex || idx + 1);
      const alreadySavedToPb = Boolean(r._clientCloudSaved) && isValidPbRecordIdServer(r.id);

      let id = r.id || `mort-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`;
      const clientName = String(r.borrower_name || r.client_name || r.mortgagor_name || r.name || '').trim();
      const targetBank = r.bank_name || r.client_bank_name || bank_name || 'Centenary Bank';
      const isCentenary = String(targetBank).trim().toLowerCase() === 'centenary bank';
      const bankBranchName = String(
        r.bank_branch_station ?? r.bankBranchStation ?? r.bank_branch ?? r.client_branch_location ?? r.branch ?? ''
      ).trim();
      const rawFirmBranchName = isCentenary
        ? ''
        : String(
            r.firm_branch_station || r.firmBranchStation || r.branch_name || r.branchName || (actor.hasActor ? actor.branchName : 'Kampala Central (Head Office)')
          ).trim();
      const resolvedFirmBranch = isCentenary
        ? { id: '', name: '' }
        : resolveCanonicalBranch(r.branch_id || r.branchId, rawFirmBranchName);
      const loanAmount = Number(r.loan_amount ?? r.facility_amount ?? 0) || 0;
      const grandTotal = Number(r.grand_total) || 0;
      const mortgageNo = resolveServerMortgageNo(r);
      const propDesc = String(r.property_description || r.description || r.property || '').trim();
      const comments = String(r.comments || r.notes || '').trim();
      const sourceSheet = String(r.source_sheet || 'Bulk Import').trim();
      const monthSheet = String(r.month_sheet || '').trim();
      const recordYear = Number(r.record_year) || new Date().getFullYear();
      const regVal = Number(r.registration_fee ?? r.registration ?? 0);
      const otherVal = Number(r.other_fees ?? r.other_disbursements ?? r.other ?? 0);
      const normalizedStatus = normalizeServerMortgageStatus(r.status, Boolean(r.date_of_return));

      const rowMissing: string[] = [];
      if (!clientName) rowMissing.push('borrower_name: Cannot be blank.');
      if (!mortgageNo) rowMissing.push('mortgage_no: Cannot be blank.');
      if (rowMissing.length > 0) {
        pbFailedCount += 1;
        pbErrors.push({
          rowIndex,
          clientName: clientName || `Row ${rowIndex}`,
          error: rowMissing.join(' | '),
        });
        continue;
      }

      const { _clientCloudSaved, _rowIndex, _hasUuid, ...cleanIncoming } = r;

      let recordForMirror: Record<string, any> = {
        ...cleanIncoming,
        id,
        client_bank_name: targetBank,
        bank_name: targetBank,
        record_year: recordYear,
        month_sheet: monthSheet,
        source_sheet: sourceSheet,
        date_of_receipt: r.date_of_receipt || null,
        bank_branch_station: bankBranchName,
        bank_branch: bankBranchName,
        branch: bankBranchName,
        client_branch_location: bankBranchName,
        firm_branch_station: isCentenary ? '' : rawFirmBranchName || resolvedFirmBranch.name,
        branch_id: isCentenary ? '' : resolvedFirmBranch.id,
        branch_name: isCentenary ? '' : rawFirmBranchName || resolvedFirmBranch.name,
        mortgage_no: mortgageNo,
        file_number: String(r.file_number || mortgageNo).trim(),
        rim_no: String(r.rim_no || mortgageNo).trim(),
        borrower_name: clientName,
        mortgagor_name: clientName,
        client_name: clientName,
        name: clientName,
        loan_amount: loanAmount,
        facility_amount: loanAmount,
        stamp_duty: Number(r.stamp_duty) || 0,
        extra_copies: Number(r.extra_copies) || 0,
        registration: regVal,
        registration_fee: regVal,
        other: otherVal,
        other_fees: otherVal,
        other_disbursements: otherVal,
        bank_charges: Number(r.bank_charges) || 0,
        transport: Number(r.transport) || 0,
        linkage_fees: Number(r.linkage_fees) || 0,
        total_disbursements: Number(r.total_disbursements) || 0,
        legal_fees: Number(r.legal_fees) || 0,
        vat_18: Number(r.vat_18) || 0,
        grand_total: grandTotal,
        date_of_payment: r.date_of_payment || null,
        date_of_return: r.date_of_return || null,
        property_description: propDesc,
        description: propDesc,
        department: r.department || 'Banking & Securities',
        status: normalizedStatus,
        comments,
        created_at: r.created_at || now,
        updated_at: now,
      };

      if (alreadySavedToPb) {
        pbSavedCount += 1;
      } else {
        const pbBody = buildServerPbMortgagePayload(recordForMirror);
        const hasPbId = isValidPbRecordIdServer(id);
        let pbRes = hasPbId
          ? await pbWriteMortgageWithFieldPruning(
              'PATCH',
              `/api/collections/mortgage_cases/records/${encodeURIComponent(id)}`,
              bearerToken,
              suToken,
              pbBody
            )
          : await pbWriteMortgageWithFieldPruning(
              'POST',
              '/api/collections/mortgage_cases/records',
              bearerToken,
              suToken,
              pbBody
            );
        if (!pbRes.ok && hasPbId && pbRes.status === 404) {
          pbRes = await pbWriteMortgageWithFieldPruning(
            'POST',
            '/api/collections/mortgage_cases/records',
            bearerToken,
            suToken,
            pbBody
          );
        }

        if (pbRes.ok && pbRes.data?.id) {
          id = String(pbRes.data.id);
          recordForMirror = normalizeServerPbMortgageRecord({ ...recordForMirror, ...pbRes.data, id }, targetBank);
          pbSavedCount += 1;
        } else {
          pbFailedCount += 1;
          pbErrors.push({
            rowIndex,
            clientName,
            error: formatServerPbError(pbRes, 'Failed to write mortgage record to central database.'),
          });
        }
      }

      if (isCentenary) {
        normalizedCentenary.push(recordForMirror);
      }
      normalizedNewMortgages.push(recordForMirror);
    }

    const mergeAdditiveById = (existing: any[], incoming: any[]) => {
      const merged = [...existing];
      const idIndexMap = new Map<string, number>();
      merged.forEach((item, idx) => {
        if (item?.id) idIndexMap.set(String(item.id), idx);
      });

      const newItems: any[] = [];
      incoming.forEach((item) => {
        const key = String(item.id);
        const existingIdx = idIndexMap.get(key);
        if (existingIdx !== undefined) {
          merged[existingIdx] = { ...merged[existingIdx], ...item };
        } else {
          newItems.push(item);
        }
      });

      return [...newItems, ...merged];
    };

    (db as any).mortgages = mergeAdditiveById(currentMortgages, normalizedNewMortgages);
    if (normalizedCentenary.length > 0) {
      (db as any).centenary_mortgage_cases = mergeAdditiveById(centenaryCases, normalizedCentenary);
    }
    writeDatabase(db);
    lastPbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      count: normalizedNewMortgages.length,
      pbSavedCount,
      pbFailedCount,
      pbErrors: pbErrors.slice(0, 25),
      cloudSaved: pbFailedCount === 0 && pbSavedCount > 0,
      records: normalizedNewMortgages,
      message:
        pbFailedCount === 0
          ? `Successfully synced ${pbSavedCount} mortgage records to central database.`
          : `Synced ${pbSavedCount} of ${normalizedNewMortgages.length} records to central database (${pbFailedCount} failed).`,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==============================================================================
// Independent Finance Trust Bank (FTB) Mortgage API Routes (`ftb_mortgages`)
// Completely separated from Centenary Bank and `mortgage_cases`
// ==============================================================================
const FTB_PB_COLLECTION = 'ftb_mortgages';
const FTB_CANONICAL_BANK = 'Finance Trust';
let lastPbFtbMortgagesSyncAt = 0;

function parseServerFtbMeta(raw: any): Record<string, any> {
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

const FTB_VALID_STATUSES = [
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
const FTB_VALID_STATUS_SET = new Set(FTB_VALID_STATUSES);
const FTB_CORE_REQUIRED_FIELDS = new Set(['borrower_name', 'branch_id', 'status']);

function toServerFtbNum(val: any): number {
  if (val === null || val === undefined || val === '') return 0;
  const n = typeof val === 'number' ? val : parseFloat(String(val).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
}

function expandServerFtbScientificString(input: string): string {
  const match = input.match(/^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) return input;
  const sign = match[1] === '-' ? '-' : '';
  const intPart = match[2];
  const fracPart = match[3] || '';
  const exp = parseInt(match[4], 10);
  if (!Number.isFinite(exp) || Math.abs(exp) > 100) return input;
  const digits = intPart + fracPart;
  const decimalPos = intPart.length + exp;
  if (decimalPos <= 0) {
    const decimals = `${'0'.repeat(Math.abs(decimalPos))}${digits}`.replace(/0+$/, '');
    return decimals ? `${sign}0.${decimals}` : '0';
  }
  if (decimalPos >= digits.length) {
    return `${sign}${digits}${'0'.repeat(decimalPos - digits.length)}`;
  }
  const left = digits.slice(0, decimalPos);
  const right = digits.slice(decimalPos).replace(/0+$/, '');
  return right ? `${sign}${left}.${right}` : `${sign}${left}`;
}

function formatExactServerFtbPrn(raw: any): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return '';
    if (Math.abs(raw) < 1e21 && Number.isInteger(raw)) {
      return raw.toFixed(0);
    }
    return expandServerFtbScientificString(String(raw));
  }
  const cleaned = String(raw).replace(/\u00a0/g, ' ').trim();
  if (!cleaned) return '';
  if (/^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(cleaned)) {
    return expandServerFtbScientificString(cleaned);
  }
  if (/^\d+\.0+$/.test(cleaned)) {
    return cleaned.replace(/\.0+$/, '');
  }
  return cleaned;
}

const SERVER_IGNORED_PRN_TOKENS = new Set([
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

function isServerPlaceholderPrn(raw: any): boolean {
  if (raw === null || raw === undefined) return true;
  const cleaned = String(raw)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!cleaned) return true;
  const compactSlash = cleaned.replace(/\s*\/\s*/g, '/');
  const trimmedPunct = cleaned.replace(/[.!?:;]+$/g, '').trim();
  if (
    SERVER_IGNORED_PRN_TOKENS.has(cleaned) ||
    SERVER_IGNORED_PRN_TOKENS.has(compactSlash) ||
    SERVER_IGNORED_PRN_TOKENS.has(trimmedPunct)
  ) {
    return true;
  }
  if (/\bprns?\s+not\s+captured(?:\s+by\s+clerk)?\b/i.test(cleaned)) {
    return true;
  }
  if (/^not\s+captured(?:\s+by\s+clerk)?$/i.test(trimmedPunct)) {
    return true;
  }
  return /^[-–—_./\\,\s]+$/.test(cleaned);
}

function splitServerFtbPrns(raw: any): string[] {
  if (raw === null || raw === undefined) return [];
  if (typeof raw === 'number') {
    const single = formatExactServerFtbPrn(raw);
    return single && !isServerPlaceholderPrn(single) ? [single] : [];
  }
  const str = String(raw).replace(/\u00a0/g, ' ').trim();
  if (!str || isServerPlaceholderPrn(str)) return [];
  const sanitized = str.replace(/(^|[/,;\n\s])n\s*\/\s*a(?=$|[/,;\n\s])/gi, '$1');
  if (!sanitized.includes('/')) {
    const single = formatExactServerFtbPrn(sanitized);
    return single && !isServerPlaceholderPrn(single) ? [single] : [];
  }
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const segment of sanitized.split('/')) {
    const formatted = formatExactServerFtbPrn(segment);
    if (formatted && !isServerPlaceholderPrn(formatted) && !seen.has(formatted)) {
      seen.add(formatted);
      parts.push(formatted);
    }
  }
  return parts;
}

function normalizeServerFtbPrnString(raw: any): string {
  return splitServerFtbPrns(raw).join(' / ');
}

function normalizeServerFtbStatus(rawStatus?: any, hasReturnDate = false): string {
  const raw = String(rawStatus ?? '').trim();
  if (!raw) return hasReturnDate ? 'Completed' : 'Active';
  if (FTB_VALID_STATUS_SET.has(raw)) return raw;
  const firstSegment = raw.split(/[\/|,;]+/)[0].trim().toLowerCase();
  const matched = FTB_VALID_STATUSES.find((s) => s.toLowerCase() === firstSegment);
  if (matched) return matched;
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

const SERVER_CANONICAL_MONTHS = [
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

function normalizeServerCanonicalMonthName(raw?: any): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const idx = Math.trunc(raw);
    return idx >= 1 && idx <= 12 ? SERVER_CANONICAL_MONTHS[idx - 1] : '';
  }
  const clean = String(raw).trim().toLowerCase();
  if (!clean) return '';
  if (/^\d{1,2}$/.test(clean)) {
    const idx = Number(clean);
    return idx >= 1 && idx <= 12 ? SERVER_CANONICAL_MONTHS[idx - 1] : '';
  }
  const exact = SERVER_CANONICAL_MONTHS.find((m) => m.toLowerCase() === clean);
  if (exact) return exact;
  const prefix3 = clean.slice(0, 3);
  return SERVER_CANONICAL_MONTHS.find((m) => m.toLowerCase().startsWith(prefix3)) || '';
}

function parseServerMortgageIsoDate(raw?: any): string {
  if (raw === null || raw === undefined || raw === '') return '';
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${raw.getFullYear()}-${pad(raw.getMonth() + 1)}-${pad(raw.getDate())}`;
  }
  const str = String(raw).replace(/\u00a0/g, ' ').trim();
  if (!str) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const ymd = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const d = Number(ymd[3]);
    if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${pad(m)}-${pad(d)}`;
    }
  }
  const dmy = str.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:\s.*)?$/);
  if (dmy) {
    const first = Number(dmy[1]);
    const second = Number(dmy[2]);
    let y = Number(dmy[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    if (y >= 1900 && y <= 2100) {
      if (second >= 1 && second <= 12 && first >= 1 && first <= 31) {
        return `${y}-${pad(second)}-${pad(first)}`;
      }
      if (first >= 1 && first <= 12 && second >= 1 && second <= 31) {
        return `${y}-${pad(first)}-${pad(second)}`;
      }
    }
  }
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    if (y >= 1900 && y <= 2100) {
      return `${y}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
    }
  }
  return '';
}

function deriveServerMortgagePeriod(
  dateOfInstruction?: any,
  fallbackDate?: any,
  existingMonth?: any,
  existingYear?: any
): { month_sheet: string; record_year: number | undefined; isoDate: string } {
  const isoDate =
    parseServerMortgageIsoDate(dateOfInstruction) || parseServerMortgageIsoDate(fallbackDate);
  if (isoDate) {
    const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
      const y = Number(m[1]);
      const monthIdx = Number(m[2]);
      return {
        month_sheet: monthIdx >= 1 && monthIdx <= 12 ? SERVER_CANONICAL_MONTHS[monthIdx - 1] : '',
        record_year: Number.isFinite(y) ? y : undefined,
        isoDate,
      };
    }
  }
  const fallbackYear = Number(existingYear);
  return {
    month_sheet: normalizeServerCanonicalMonthName(existingMonth),
    record_year:
      Number.isFinite(fallbackYear) && fallbackYear >= 1900 ? fallbackYear : undefined,
    isoDate: '',
  };
}

const SERVER_CANONICAL_MK_OFFICES: Array<{ id: string; name: string }> = [
  { id: 'kla-hq', name: 'Kampala Central (Head Office)' },
  { id: 'ftp-reg', name: 'Fort Portal Regional Office' },
  { id: 'mbr-reg', name: 'Mbarara Regional Office' },
  { id: 'msk-reg', name: 'Masaka Regional Office' },
  { id: 'jnj-reg', name: 'Jinja Regional Office' },
  { id: 'glu-reg', name: 'Gulu Regional Office' },
  { id: 'msn-reg', name: 'Masindi Regional Office' },
];

function resolveKnownServerMkOfficeKey(branchId?: any, branchName?: any): string | null {
  const cleanId = String(branchId ?? '').trim().replace(/\s+/g, ' ');
  const cleanName = String(branchName ?? '').trim().replace(/\s+/g, ' ');
  if (cleanId && SERVER_CANONICAL_MK_OFFICES.some((o) => o.id === cleanId)) {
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

function resolveServerMkOfficeLabel(branchId?: any, branchName?: any): string {
  const knownKey = resolveKnownServerMkOfficeKey(branchId, branchName);
  if (knownKey) {
    const found = SERVER_CANONICAL_MK_OFFICES.find((o) => o.id === knownKey);
    if (found) return found.name;
  }
  return String(branchName ?? branchId ?? '').trim().replace(/\s+/g, ' ');
}

function matchesServerMkOfficeFilter(rec: Record<string, any>, mkOffice?: string): boolean {
  const targetClean = String(mkOffice ?? '').trim().replace(/\s+/g, ' ');
  if (!targetClean || targetClean.toLowerCase() === 'all') return true;
  const targetKnownKey = resolveKnownServerMkOfficeKey(targetClean, targetClean);
  const recName = String(rec?.firm_branch_station ?? rec?.branch_name ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  const recId = String(rec?.branch_id ?? '').trim().replace(/\s+/g, ' ');
  if (!recName && !recId) return false;

  if (targetKnownKey) {
    const recKnownKey = resolveKnownServerMkOfficeKey(recId, recName);
    if (recKnownKey && recKnownKey === targetKnownKey) return true;
  }
  const targetLower = targetClean.toLowerCase();
  return Boolean(
    (recName && recName.toLowerCase() === targetLower) ||
      (recId && recId.toLowerCase() === targetLower)
  );
}

function matchesServerBankBranchFilter(rec: Record<string, any>, bankBranch?: string): boolean {
  const target = String(bankBranch ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
  if (!target || target === 'all') return true;
  const recBranch = String(rec?.bank_branch_station ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
  return Boolean(recBranch && recBranch === target);
}

const SERVER_PRN_PAYMENT_STATUS_VALUES = ['Verified', 'Unverified'] as const;

function normalizeServerPrnPaymentStatus(raw?: any): '' | 'Verified' | 'Unverified' {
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

function resolveServerEffectivePrnStatus(
  rawPrn: any,
  rawStatus?: any
): 'Verified' | 'Unverified' {
  if (isServerPlaceholderPrn(rawPrn) || splitServerFtbPrns(rawPrn).length === 0) {
    return 'Unverified';
  }
  return normalizeServerPrnPaymentStatus(rawStatus) || 'Verified';
}

function normalizeServerBankBranchLabel(raw: any): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ');
}

function mergeServerBankBranches(
  ...lists: Array<Array<string | undefined | null> | undefined>
): string[] {
  const byLower = new Map<string, string>();
  const register = (raw: any) => {
    const clean = normalizeServerBankBranchLabel(raw);
    if (!clean) return;
    const lower = clean.toLowerCase();
    const prev = byLower.get(lower);
    if (!prev || (prev === prev.toLowerCase() && clean !== clean.toLowerCase())) {
      byLower.set(lower, clean);
    }
  };
  lists.forEach((list) => {
    if (Array.isArray(list)) list.forEach(register);
  });
  return Array.from(byLower.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' })
  );
}

function canonicalizeServerBankBranch(raw: any, existingBranches: string[] = []): string {
  const clean = normalizeServerBankBranchLabel(raw);
  if (!clean) return '';
  const targetLower = clean.toLowerCase();
  for (const branch of existingBranches) {
    const existingClean = normalizeServerBankBranchLabel(branch);
    if (existingClean && existingClean.toLowerCase() === targetLower) {
      return existingClean;
    }
  }
  return clean;
}

function getPersistedServerBankBranches(db: any, bankKey: 'ftb' | 'opb'): string[] {
  const stored = Array.isArray(db?.bank_branch_stations?.[bankKey])
    ? db.bank_branch_stations[bankKey]
    : [];
  const collectionKey = bankKey === 'opb' ? 'opb_mortgages' : 'ftb_mortgages';
  const fromRecords = Array.isArray(db?.[collectionKey])
    ? db[collectionKey].map((rec: any) => rec?.bank_branch_station)
    : [];
  return mergeServerBankBranches(stored, fromRecords);
}

function rememberServerBankBranches(
  db: any,
  bankKey: 'ftb' | 'opb',
  branches: Array<string | undefined | null>
): string[] {
  const current = getPersistedServerBankBranches(db, bankKey);
  const next = mergeServerBankBranches(current, branches);
  if (!db.bank_branch_stations || typeof db.bank_branch_stations !== 'object') {
    db.bank_branch_stations = {};
  }
  db.bank_branch_stations[bankKey] = next;
  return next;
}

function matchesServerPaymentStatusPrnFilter(
  rec: Record<string, any>,
  paymentStatusPrn?: string
): boolean {
  const rawFilter = String(paymentStatusPrn ?? '').trim();
  if (!rawFilter || rawFilter.toLowerCase() === 'all') return true;
  const currentStatus = resolveServerEffectivePrnStatus(
    rec?.prn ?? rec?.PRN ?? rec?.metadata?.prn ?? '',
    rec?.prn_status ||
      rec?.PRN_Status ||
      rec?.payment_status_prn ||
      rec?.metadata?.prn_status ||
      rec?.metadata?.PRN_Status ||
      rec?.metadata?.payment_status_prn
  );
  if (rawFilter.toLowerCase() === 'unset' || rawFilter.toLowerCase() === 'empty') {
    return !currentStatus;
  }
  const target = normalizeServerPrnPaymentStatus(rawFilter);
  if (!target) return true;
  return currentStatus === target;
}

function filterServerMortgageRecordsByPeriod(
  records: Array<Record<string, any>>,
  query: Record<string, any>,
  systemBranches: Array<Record<string, any>> = [],
  extraBankBranches: string[] = []
): {
  filtered: Array<Record<string, any>>;
  availableYears: number[];
  availableMkOffices: string[];
  availableBankBranches: string[];
} {
  const yearsSet = new Set<number>();
  const currentYear = new Date().getFullYear();
  for (let y = currentYear; y >= Math.max(2019, currentYear - 6); y -= 1) {
    yearsSet.add(y);
  }

  const mkOfficeByKey = new Map<string, string>();
  const registerMkOffice = (rawId?: any, rawName?: any) => {
    const label = resolveServerMkOfficeLabel(rawId, rawName);
    if (!label) return;
    const knownKey = resolveKnownServerMkOfficeKey(rawId, rawName);
    const mapKey = knownKey || `label:${label.toLowerCase()}`;
    if (!mkOfficeByKey.has(mapKey)) {
      mkOfficeByKey.set(mapKey, label);
    }
  };

  SERVER_CANONICAL_MK_OFFICES.forEach((o) => registerMkOffice(o.id, o.name));
  systemBranches.forEach((b) => {
    if (b) registerMkOffice(b.id || b.branch_id, b.branch_name || b.name);
  });

  const bankBranchByLower = new Map<string, string>();
  const registerBankBranch = (raw: any) => {
    const clean = normalizeServerBankBranchLabel(raw);
    if (!clean) return;
    const lower = clean.toLowerCase();
    const prev = bankBranchByLower.get(lower);
    if (!prev || (prev === prev.toLowerCase() && clean !== clean.toLowerCase())) {
      bankBranchByLower.set(lower, clean);
    }
  };
  extraBankBranches.forEach(registerBankBranch);

  records.forEach((rec) => {
    const p = deriveServerMortgagePeriod(
      rec.date_of_instruction,
      rec.date_of_receipt,
      rec.month_sheet,
      rec.record_year
    );
    if (p.record_year && p.record_year >= 1990 && p.record_year <= 2100) {
      yearsSet.add(p.record_year);
    }
    const recFirmName = rec.firm_branch_station || rec.branch_name || '';
    const recFirmId = rec.branch_id || '';
    if (String(recFirmName).trim() || String(recFirmId).trim()) {
      registerMkOffice(recFirmId, recFirmName);
    }
    registerBankBranch(rec?.bank_branch_station);
  });

  const targetYearRaw = query.record_year ?? query.year ?? '';
  const targetYear =
    String(targetYearRaw).trim() !== '' ? Number(targetYearRaw) : NaN;
  const targetMonth = normalizeServerCanonicalMonthName(query.month ?? query.month_sheet ?? '');
  const dateFrom = parseServerMortgageIsoDate(query.dateFrom ?? query.date_from);
  const dateTo = parseServerMortgageIsoDate(query.dateTo ?? query.date_to);
  const mkOfficeFilter = String(
    query.mkOffice ?? query.firmBranch ?? query.firm_branch_station ?? ''
  ).trim();
  const bankBranchFilter = String(
    query.bankBranch ?? query.bank_branch_station ?? ''
  ).trim();
  const paymentStatusPrnFilter = String(
    query.prnStatus ??
      query.prn_status ??
      query.PRN_Status ??
      query.paymentStatusPrn ??
      query.payment_status_prn ??
      ''
  ).trim();

  const filtered = records.filter((rec) => {
    const p = deriveServerMortgagePeriod(
      rec.date_of_instruction,
      rec.date_of_receipt,
      rec.month_sheet,
      rec.record_year
    );
    if (Number.isFinite(targetYear) && targetYear > 0) {
      if (!p.record_year || Number(p.record_year) !== targetYear) return false;
    }
    if (targetMonth) {
      if (!p.month_sheet || p.month_sheet.toLowerCase() !== targetMonth.toLowerCase()) {
        return false;
      }
    }
    if (dateFrom || dateTo) {
      if (!p.isoDate) return false;
      if (dateFrom && p.isoDate < dateFrom) return false;
      if (dateTo && p.isoDate > dateTo) return false;
    }
    if (mkOfficeFilter && !matchesServerMkOfficeFilter(rec, mkOfficeFilter)) {
      return false;
    }
    if (bankBranchFilter && !matchesServerBankBranchFilter(rec, bankBranchFilter)) {
      return false;
    }
    if (
      paymentStatusPrnFilter &&
      !matchesServerPaymentStatusPrnFilter(rec, paymentStatusPrnFilter)
    ) {
      return false;
    }
    return true;
  });

  return {
    filtered,
    availableYears: Array.from(yearsSet).sort((a, b) => b - a),
    availableMkOffices: Array.from(mkOfficeByKey.values()),
    availableBankBranches: Array.from(bankBranchByLower.values()).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' })
    ),
  };
}

function normalizeServerFtbRecord(raw: any): Record<string, any> {
  const meta = parseServerFtbMeta(raw?.metadata);
  const created = raw?.created_at || raw?.created || new Date().toISOString();
  const updated = raw?.updated_at || raw?.updated || created;

  const dateOfReturn = String(raw?.date_of_return ?? meta.date_of_return ?? '').trim();
  const stampDuty = toServerFtbNum(raw?.stamp_duty ?? meta.stamp_duty);
  const extraCopies = toServerFtbNum(raw?.extra_copies ?? meta.extra_copies);
  const registrationFee = toServerFtbNum(raw?.registration_fee ?? meta.registration_fee);
  const otherFees = toServerFtbNum(raw?.other_fees ?? meta.other_fees);
  const bankCharges = toServerFtbNum(raw?.bank_charges ?? meta.bank_charges);
  const transport = toServerFtbNum(raw?.transport ?? meta.transport);
  const computedDisb = stampDuty + extraCopies + registrationFee + otherFees + bankCharges + transport;
  const hasRawTotalDisb =
    raw?.total_disbursements !== undefined &&
    raw?.total_disbursements !== null &&
    raw?.total_disbursements !== '';
  const hasMetaTotalDisb =
    meta.total_disbursements !== undefined &&
    meta.total_disbursements !== null &&
    meta.total_disbursements !== '';
  const explicitTotalDisb = hasRawTotalDisb
    ? toServerFtbNum(raw.total_disbursements)
    : hasMetaTotalDisb
      ? toServerFtbNum(meta.total_disbursements)
      : null;
  const totalDisbursements =
    explicitTotalDisb !== null && (explicitTotalDisb > 0 || computedDisb === 0)
      ? explicitTotalDisb
      : computedDisb;
  const legalFees = toServerFtbNum(raw?.legal_fees ?? meta.legal_fees);
  const vat18 =
    raw?.vat_18 !== undefined || meta.vat_18 !== undefined
      ? toServerFtbNum(raw?.vat_18 ?? meta.vat_18)
      : Math.round(legalFees * 0.18);
  const grandTotal =
    raw?.grand_total !== undefined || meta.grand_total !== undefined
      ? toServerFtbNum(raw?.grand_total ?? meta.grand_total)
      : totalDisbursements + legalFees + vat18;

  const firmBranch = String(
    raw?.firm_branch_station ?? meta.firm_branch_station ?? raw?.branch_name ?? meta.branch_name ?? ''
  ).trim();
  const prn = normalizeServerFtbPrnString(raw?.prn ?? meta.prn ?? '');
  const borrowerName = String(
    raw?.borrower_name ?? meta.borrower_name ?? raw?.client_name ?? meta.client_name ?? ''
  ).trim();
  const dateOfInstruction = String(
    raw?.date_of_instruction ??
      raw?.date_of_instructions ??
      raw?.instruction_date ??
      meta.date_of_instruction ??
      raw?.date_of_receipt ??
      meta.date_of_receipt ??
      ''
  ).trim();
  const dateOfReceipt = String(
    raw?.date_of_receipt ?? meta.date_of_receipt ?? dateOfInstruction
  ).trim();
  const derivedPeriod = deriveServerMortgagePeriod(
    dateOfInstruction,
    dateOfReceipt,
    raw?.month_sheet ?? meta.month_sheet,
    raw?.record_year ?? meta.record_year
  );
  const yearVal =
    derivedPeriod.record_year ||
    (created ? new Date(created).getFullYear() : new Date().getFullYear());

  const amountPaid = toServerFtbNum(raw?.amount_paid ?? meta.amount_paid);
  const dueBalance = computeDueBalance(grandTotal, amountPaid);
  const dateOfPayment = String(raw?.date_of_payment ?? meta.date_of_payment ?? '').trim();
  const statusOfPayment = deriveMortgagePaymentStatus(
    amountPaid,
    grandTotal,
    raw?.status_of_payment ?? meta.status_of_payment,
    dateOfPayment
  );
  const paymentHistory = normalizePaymentHistory(
    meta.payment_history ?? raw?.payment_history,
    grandTotal,
    amountPaid
  );
  const lifecycle = extractMortgageLifecycleState({ ...raw, metadata: meta });
  const normalizedMeta: Record<string, any> = {
    ...meta,
    due_balance: dueBalance,
    status_of_payment: statusOfPayment,
    file_lifecycle_status: lifecycle.file_lifecycle_status,
    settled_date: lifecycle.settled_date,
    settlement_ref: lifecycle.settlement_ref,
    settled_by: lifecycle.settled_by,
    ...(lifecycle.lifecycle_history.length > 0 ? { lifecycle_history: lifecycle.lifecycle_history } : {}),
    ...(paymentHistory.length > 0 ? { payment_history: paymentHistory } : {}),
  };

  return {
    ...meta,
    ...raw,
    id: String(raw?.id || ''),
    bank_name: FTB_CANONICAL_BANK,
    client_bank_name: FTB_CANONICAL_BANK,
    record_year: yearVal,
    month_sheet: derivedPeriod.month_sheet,
    date_of_instruction: dateOfInstruction,
    date_of_receipt: dateOfReceipt,
    bank_branch_station: String(raw?.bank_branch_station ?? meta.bank_branch_station ?? '').trim(),
    firm_branch_station: firmBranch,
    branch_id: String(raw?.branch_id ?? meta.branch_id ?? '').trim(),
    branch_name: String(raw?.branch_name ?? meta.branch_name ?? firmBranch).trim(),
    prn,
    borrower_name: borrowerName,
    property_description: String(
      raw?.property_description ?? meta.property_description ?? ''
    ).trim(),
    loan_amount: toServerFtbNum(raw?.loan_amount ?? meta.loan_amount),
    status: normalizeServerFtbStatus(raw?.status ?? meta.status, Boolean(dateOfReturn)),
    prn_status: resolveServerEffectivePrnStatus(
      prn,
      raw?.prn_status ||
        raw?.PRN_Status ||
        raw?.payment_status_prn ||
        meta.prn_status ||
        meta.PRN_Status ||
        meta.payment_status_prn
    ),
    stamp_duty: stampDuty,
    extra_copies: extraCopies,
    registration_fee: registrationFee,
    other_fees: otherFees,
    bank_charges: bankCharges,
    transport,
    total_disbursements: totalDisbursements,
    legal_fees: legalFees,
    vat_18: vat18,
    grand_total: grandTotal,
    amount_paid: amountPaid,
    due_balance: dueBalance,
    status_of_payment: statusOfPayment,
    file_lifecycle_status: lifecycle.file_lifecycle_status,
    settled_date: lifecycle.settled_date,
    settlement_ref: lifecycle.settlement_ref,
    settled_by: lifecycle.settled_by,
    date_of_payment: dateOfPayment,
    date_of_return: dateOfReturn,
    comments: String(raw?.comments ?? meta.comments ?? '').trim(),
    department: String(raw?.department ?? meta.department ?? 'Banking & Securities').trim(),
    assigned_lawyer_name: String(raw?.assigned_lawyer_name ?? meta.assigned_lawyer_name ?? '').trim(),
    assigned_lawyer_id: String(raw?.assigned_lawyer_id ?? meta.assigned_lawyer_id ?? '').trim(),
    metadata: normalizedMeta,
    created_at: created,
    updated_at: updated,
  };
}

function buildServerFtbPbPayload(record: Record<string, any>): Record<string, any> {
  const norm = normalizeServerFtbRecord(record);
  const existingMeta = parseServerFtbMeta(record?.metadata);
  const {
    payment_status_prn: _legacyPrnStatus,
    PRN_Status: _legacyUpperPrnStatus,
    ...cleanMeta
  } = existingMeta;
  const structuredFields = {
    bank_name: FTB_CANONICAL_BANK,
    record_year: norm.record_year,
    month_sheet: norm.month_sheet,
    date_of_instruction: norm.date_of_instruction || norm.date_of_receipt || '',
    date_of_receipt: norm.date_of_receipt || norm.date_of_instruction || '',
    bank_branch_station: norm.bank_branch_station,
    firm_branch_station: norm.firm_branch_station,
    branch_id: norm.branch_id,
    branch_name: norm.branch_name,
    prn: norm.prn,
    borrower_name: norm.borrower_name,
    property_description: norm.property_description,
    loan_amount: norm.loan_amount,
    status: norm.status,
    prn_status: norm.prn_status || '',
    stamp_duty: norm.stamp_duty,
    extra_copies: norm.extra_copies,
    registration_fee: norm.registration_fee,
    other_fees: norm.other_fees,
    bank_charges: norm.bank_charges,
    transport: norm.transport,
    total_disbursements: norm.total_disbursements,
    legal_fees: norm.legal_fees,
    vat_18: norm.vat_18,
    grand_total: norm.grand_total,
    amount_paid: norm.amount_paid,
    due_balance: norm.due_balance,
    file_lifecycle_status: normalizeMortgageLifecycleStatus(norm.file_lifecycle_status),
    settled_date: norm.settled_date || '',
    settlement_ref: norm.settlement_ref || '',
    settled_by: norm.settled_by || '',
    date_of_payment: norm.date_of_payment,
    date_of_return: norm.date_of_return,
    comments: norm.comments,
    department: norm.department || 'Banking & Securities',
    assigned_lawyer_name: norm.assigned_lawyer_name || '',
    assigned_lawyer_id: norm.assigned_lawyer_id || '',
  };

  const normalizedHistory = normalizePaymentHistory(
    existingMeta.payment_history ?? record?.payment_history ?? norm.metadata?.payment_history,
    norm.grand_total,
    norm.amount_paid
  );
  const lifecycleState = extractMortgageLifecycleState({
    ...norm,
    metadata: { ...cleanMeta, ...(norm.metadata || {}) },
  });

  return {
    ...structuredFields,
    metadata: {
      ...cleanMeta,
      ...structuredFields,
      status_of_payment: norm.status_of_payment,
      payment_history: normalizedHistory,
      lifecycle_history: lifecycleState.lifecycle_history,
    },
  };
}

async function pbWriteFtbWithFieldPruning(
  method: 'POST' | 'PATCH',
  apiPath: string,
  userToken: string,
  suToken: string | null,
  body: Record<string, any>
): Promise<{ ok: boolean; status: number; data: any }> {
  const tryWithToken = async (token: string) => {
    const attemptBody: Record<string, any> = { ...body };
    let res: { ok: boolean; status: number; data: any } = { ok: false, status: 0, data: null };
    let triedRelaxPrn = false;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      res = await pbRequest(apiPath, { method, token, body: attemptBody });
      if (res.ok) return res;
      const fieldErrors = res.data?.data;
      if (res.status === 400 && fieldErrors && typeof fieldErrors === 'object') {
        const badKeys = Object.keys(fieldErrors);
        if (
          fieldErrors.prn &&
          String(fieldErrors.prn?.code || '').toLowerCase() === 'validation_required'
        ) {
          if (suToken && !triedRelaxPrn) {
            triedRelaxPrn = true;
            const bootRes = await bootstrapFtbMortgagesCollection(suToken);
            if (bootRes.ok) continue;
          }
          break;
        }
        if (badKeys.some((k) => FTB_CORE_REQUIRED_FIELDS.has(k))) {
          break;
        }
        let pruned = false;
        for (const k of badKeys) {
          if (k === 'prn') continue;
          if (k in attemptBody) {
            delete attemptBody[k];
            pruned = true;
          }
        }
        if (pruned && Object.keys(attemptBody).length > 0) continue;
      }
      break;
    }
    return res;
  };

  if (userToken) {
    const first = await tryWithToken(userToken);
    if (first.ok) return first;
    if (suToken && (first.status === 401 || first.status === 403 || first.status === 404)) {
      return await tryWithToken(suToken);
    }
    return first;
  }
  if (suToken) {
    return await tryWithToken(suToken);
  }
  return { ok: false, status: 401, data: { message: 'Missing authentication token for ftb_mortgages.' } };
}

const FTB_PB_BOOTSTRAP_FIELDS: Array<Record<string, any>> = [
  { name: 'bank_name', type: 'text', required: false },
  { name: 'record_year', type: 'number', required: false, onlyInt: true },
  { name: 'month_sheet', type: 'text', required: false },
  { name: 'date_of_instruction', type: 'text', required: false },
  { name: 'date_of_receipt', type: 'text', required: false },
  { name: 'bank_branch_station', type: 'text', required: false },
  { name: 'firm_branch_station', type: 'text', required: false },
  { name: 'branch_id', type: 'text', required: true },
  { name: 'branch_name', type: 'text', required: false },
  { name: 'prn', type: 'text', required: false },
  { name: 'borrower_name', type: 'text', required: true },
  { name: 'property_description', type: 'text', required: false },
  { name: 'loan_amount', type: 'number', required: false },
  {
    name: 'status',
    type: 'select',
    required: true,
    maxSelect: 1,
    values: [...FTB_VALID_STATUSES],
  },
  {
    name: 'prn_status',
    type: 'select',
    required: false,
    maxSelect: 1,
    values: [...SERVER_PRN_PAYMENT_STATUS_VALUES],
  },
  { name: 'stamp_duty', type: 'number', required: false },
  { name: 'extra_copies', type: 'number', required: false },
  { name: 'registration_fee', type: 'number', required: false },
  { name: 'other_fees', type: 'number', required: false },
  { name: 'bank_charges', type: 'number', required: false },
  { name: 'transport', type: 'number', required: false },
  { name: 'total_disbursements', type: 'number', required: false },
  { name: 'legal_fees', type: 'number', required: false },
  { name: 'vat_18', type: 'number', required: false },
  { name: 'grand_total', type: 'number', required: false },
  { name: 'amount_paid', type: 'number', required: false },
  { name: 'due_balance', type: 'number', required: false },
  {
    name: 'file_lifecycle_status',
    type: 'select',
    required: false,
    maxSelect: 1,
    values: ['active', 'settled'],
  },
  { name: 'settled_date', type: 'text', required: false },
  { name: 'settlement_ref', type: 'text', required: false },
  { name: 'settled_by', type: 'text', required: false },
  { name: 'date_of_payment', type: 'text', required: false },
  { name: 'date_of_return', type: 'text', required: false },
  { name: 'comments', type: 'text', required: false },
  { name: 'department', type: 'text', required: false },
  { name: 'assigned_lawyer_name', type: 'text', required: false },
  { name: 'assigned_lawyer_id', type: 'text', required: false },
  { name: 'metadata', type: 'json', required: false },
];

const FTB_PB_DEFAULT_RULES = {
  listRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || @request.auth.role = 'managing_partner' || @request.auth.id = 'qqojh8jpybxuvuc' || @request.auth.email = 'esthernahereza@mkadvocates.ug' || @request.auth.id = '1pgfmt4bfq9qefx' || @request.auth.email = 'barbaranyangoma@mkadvocates.ug' || @request.auth.id = '9851n7czfczppe5' || @request.auth.email = 'janetkemigisa@mkadvocates.ug' || @request.auth.id = '8xmhff37w5xk0bl' || @request.auth.email = 'charlesmuhumuza@mkadvocates.ug')",
  viewRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || @request.auth.role = 'managing_partner' || @request.auth.id = 'qqojh8jpybxuvuc' || @request.auth.email = 'esthernahereza@mkadvocates.ug' || @request.auth.id = '1pgfmt4bfq9qefx' || @request.auth.email = 'barbaranyangoma@mkadvocates.ug' || @request.auth.id = '9851n7czfczppe5' || @request.auth.email = 'janetkemigisa@mkadvocates.ug' || @request.auth.id = '8xmhff37w5xk0bl' || @request.auth.email = 'charlesmuhumuza@mkadvocates.ug')",
  createRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || @request.auth.id = 'qqojh8jpybxuvuc' || @request.auth.email = 'esthernahereza@mkadvocates.ug')",
  updateRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || @request.auth.id = 'qqojh8jpybxuvuc' || @request.auth.email = 'esthernahereza@mkadvocates.ug')",
  deleteRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || @request.auth.id = 'qqojh8jpybxuvuc' || @request.auth.email = 'esthernahereza@mkadvocates.ug')",
};

const FTB_PB_DEFAULT_INDEXES = [
  `CREATE INDEX idx_${FTB_PB_COLLECTION}_prn ON ${FTB_PB_COLLECTION} (prn)`,
  `CREATE INDEX idx_${FTB_PB_COLLECTION}_branch_id ON ${FTB_PB_COLLECTION} (branch_id)`,
];

async function bootstrapFtbMortgagesCollection(
  suToken: string,
  options?: { timeoutMs?: number }
): Promise<{
  ok: boolean;
  created?: boolean;
  addedFields: string[];
  updatedRequiredFields: string[];
  rulesUpdated: boolean;
  error?: string;
}> {
  try {
    const timeoutMs = options?.timeoutMs;
    const existingRes = await pbRequest<any>(`/api/collections/${FTB_PB_COLLECTION}`, {
      method: 'GET',
      token: suToken,
      timeoutMs,
    });

    if (!existingRes.ok && existingRes.status === 404) {
      const createRes = await pbRequest<any>('/api/collections', {
        method: 'POST',
        token: suToken,
        timeoutMs,
        body: {
          name: FTB_PB_COLLECTION,
          type: 'base',
          ...FTB_PB_DEFAULT_RULES,
          fields: [
            ...FTB_PB_BOOTSTRAP_FIELDS,
            { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
            { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
          ],
          indexes: FTB_PB_DEFAULT_INDEXES,
        },
      });
      if (!createRes.ok) {
        return {
          ok: false,
          addedFields: [],
          updatedRequiredFields: [],
          rulesUpdated: false,
          error: formatServerPbError(createRes, 'Failed to create ftb_mortgages collection.'),
        };
      }
      return {
        ok: true,
        created: true,
        addedFields: FTB_PB_BOOTSTRAP_FIELDS.map((f) => f.name),
        updatedRequiredFields: [],
        rulesUpdated: true,
      };
    }

    if (!existingRes.ok || !existingRes.data) {
      return {
        ok: false,
        addedFields: [],
        updatedRequiredFields: [],
        rulesUpdated: false,
        error: formatServerPbError(existingRes, 'Failed to inspect ftb_mortgages collection.'),
      };
    }

    const col = existingRes.data;
    const usesV23Fields = Array.isArray(col.fields);
    const currentList: any[] = usesV23Fields
      ? col.fields.map((f: any) => ({ ...f }))
      : Array.isArray(col.schema)
        ? col.schema.map((f: any) => ({ ...f }))
        : [];
    const byName = new Map<string, any>();
    currentList.forEach((f: any) => {
      const nm = String(f?.name || '').trim();
      if (nm) byName.set(nm, f);
    });

    const addedFields: string[] = [];
    const updatedRequiredFields: string[] = [];

    for (const fieldDef of FTB_PB_BOOTSTRAP_FIELDS) {
      const existingField = byName.get(fieldDef.name);
      if (!existingField) {
        const nextField = usesV23Fields
          ? { ...fieldDef }
          : {
              name: fieldDef.name,
              type: fieldDef.type,
              required: Boolean(fieldDef.required),
              options:
                fieldDef.type === 'select'
                  ? { maxSelect: fieldDef.maxSelect ?? 1, values: fieldDef.values ?? [] }
                  : fieldDef.onlyInt
                    ? { noDecimal: true }
                    : {},
            };
        currentList.push(nextField);
        byName.set(fieldDef.name, nextField);
        addedFields.push(fieldDef.name);
      } else if (fieldDef.required && !existingField.required) {
        existingField.required = true;
        updatedRequiredFields.push(fieldDef.name);
      } else if (fieldDef.name === 'prn' && !fieldDef.required && existingField.required) {
        existingField.required = false;
        updatedRequiredFields.push(fieldDef.name);
      }
    }

    if (usesV23Fields) {
      if (!byName.has('created')) {
        currentList.push({ name: 'created', type: 'autodate', onCreate: true, onUpdate: false });
      }
      if (!byName.has('updated')) {
        currentList.push({ name: 'updated', type: 'autodate', onCreate: true, onUpdate: true });
      }
    }

    const patchBody: Record<string, any> = usesV23Fields
      ? { fields: currentList }
      : { schema: currentList };
    let rulesUpdated = false;
    (Object.keys(FTB_PB_DEFAULT_RULES) as Array<keyof typeof FTB_PB_DEFAULT_RULES>).forEach((rk) => {
      if (String(col[rk] ?? '') !== String(FTB_PB_DEFAULT_RULES[rk])) {
        patchBody[rk] = FTB_PB_DEFAULT_RULES[rk];
        rulesUpdated = true;
      }
    });

    const existingIndexes: string[] = Array.isArray(col.indexes) ? [...col.indexes] : [];
    let indexesUpdated = false;
    for (const idxSql of FTB_PB_DEFAULT_INDEXES) {
      const idxName = idxSql.match(/INDEX\s+(\S+)/i)?.[1] || '';
      if (idxName && !existingIndexes.some((s) => s.includes(idxName))) {
        existingIndexes.push(idxSql);
        indexesUpdated = true;
      }
    }
    if (indexesUpdated) {
      patchBody.indexes = existingIndexes;
    }

    if (addedFields.length === 0 && updatedRequiredFields.length === 0 && !rulesUpdated && !indexesUpdated) {
      return {
        ok: true,
        addedFields: [],
        updatedRequiredFields: [],
        rulesUpdated: false,
      };
    }

    const patchRes = await pbRequest<any>(`/api/collections/${encodeURIComponent(col.id || FTB_PB_COLLECTION)}`, {
      method: 'PATCH',
      token: suToken,
      body: patchBody,
      timeoutMs,
    });

    if (!patchRes.ok) {
      return {
        ok: false,
        addedFields: [],
        updatedRequiredFields: [],
        rulesUpdated: false,
        error: formatServerPbError(patchRes, 'Failed to bootstrap ftb_mortgages schema.'),
      };
    }

    return {
      ok: true,
      addedFields,
      updatedRequiredFields,
      rulesUpdated,
    };
  } catch (err: any) {
    return {
      ok: false,
      addedFields: [],
      updatedRequiredFields: [],
      rulesUpdated: false,
      error: err?.message || 'Failed to sync ftb_mortgages schema.',
    };
  }
}

function formatServerFtbPbError(
  res: { status: number; data: any; error?: string },
  fallback: string
): string {
  const rawLower = String(res?.data?.message || res?.error || '').trim().toLowerCase();
  if (
    rawLower.includes('missing collection context') ||
    rawLower.includes('missing or invalid collection context')
  ) {
    return 'Collection ftb_mortgages has not been created in the central database yet. Saved to the firm register; create the ftb_mortgages collection to enable cross-computer sync.';
  }
  if (res?.status === 403 && rawLower.includes('only superusers can perform this action')) {
    return 'Collection ftb_mortgages API rules are currently restricted to Superusers only in the central database. Unlock the 5 API rules to @request.auth.id != "" to enable staff sync.';
  }
  return formatServerPbError(res, fallback);
}

const SERVER_FTB_LIST_FIELDS =
  'id,bank_name,record_year,month_sheet,date_of_instruction,date_of_receipt,bank_branch_station,firm_branch_station,branch_id,branch_name,prn,borrower_name,property_description,loan_amount,status,prn_status,stamp_duty,extra_copies,registration_fee,other_fees,bank_charges,transport,total_disbursements,legal_fees,vat_18,grand_total,amount_paid,due_balance,file_lifecycle_status,settled_date,settlement_ref,settled_by,date_of_payment,date_of_return,comments,department,assigned_lawyer_name,assigned_lawyer_id,created,updated';

let isFtbBgSyncInFlight = false;
let lastPbFtbWatermark = '';
let ftbLifecycleSchemaEnsured = false;

function stripHeavyMortgageMetadata<T extends Record<string, any>>(rec: T): T {
  if (!rec || typeof rec !== 'object') return rec;
  const { metadata: _ignoredMetadata, ...slim } = rec;
  return slim as T;
}

async function syncServerFtbFromPb(
  bearerToken: string,
  force = false
): Promise<{ items: any[] | null; pbSynced: boolean }> {
  const verifiedActor = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
  const suToken = verifiedActor ? await getPbSuperuserToken() : null;
  const effectiveToken = bearerToken || suToken || '';
  if (!effectiveToken) return { items: null, pbSynced: false };

  if (force) {
    knownMissingPbCollections.delete(FTB_PB_COLLECTION);
  }

  let pbRes = await pbListCollectionWithMeta<any>(FTB_PB_COLLECTION, effectiveToken, {
    sort: '-created',
    fields: SERVER_FTB_LIST_FIELDS,
    perPage: '200',
  });
  if ((!pbRes.ok || pbRes.items.length === 0) && suToken && effectiveToken !== suToken) {
    if (force) {
      knownMissingPbCollections.delete(FTB_PB_COLLECTION);
    }
    const suRes = await pbListCollectionWithMeta<any>(FTB_PB_COLLECTION, suToken, {
      sort: '-created',
      fields: SERVER_FTB_LIST_FIELDS,
      perPage: '200',
    });
    if (suRes.ok) {
      pbRes = suRes;
    }
  }

  if (!pbRes.ok) {
    return { items: null, pbSynced: false };
  }

  lastPbFtbMortgagesSyncAt = Date.now();
  const latestDb = readDatabase();
  const existingById = new Map<string, any>();
  const existingList: any[] = Array.isArray((latestDb as any).ftb_mortgages)
    ? (latestDb as any).ftb_mortgages
    : [];
  existingList.forEach((item) => {
    if (item?.id) existingById.set(String(item.id), item);
  });

  const byId = new Map<string, any>();
  let latestUpdated = '';
  let latestId = '';
  pbRes.items.forEach((row) => {
    const upd = String(row?.updated || '');
    if (upd > latestUpdated) {
      latestUpdated = upd;
      latestId = String(row?.id || '');
    }
    const prev = existingById.get(String(row?.id || ''));
    const hasPbLifecycleColumn = row && Object.prototype.hasOwnProperty.call(row, 'file_lifecycle_status');
    const mergedRow =
      !hasPbLifecycleColumn && prev
        ? {
            ...row,
            file_lifecycle_status: prev.file_lifecycle_status,
            settled_date: prev.settled_date,
            settlement_ref: prev.settlement_ref,
            settled_by: prev.settled_by,
          }
        : row;
    const norm = normalizeServerFtbRecord(mergedRow);
    if (norm.id) byId.set(norm.id, norm);
  });
  const reconciled = Array.from(byId.values());
  lastPbFtbWatermark = `${reconciled.length}:${latestId}:${latestUpdated}`;

  // Reconcile strictly against PocketBase (pruning deleted IDs, including when 0 records remain)
  (latestDb as any).ftb_mortgages = reconciled;
  writeDatabase(latestDb);
  return { items: reconciled, pbSynced: true };
}

app.get('/api/ftb-mortgages', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({
        success: false,
        data: [],
        error: 'Authentication required to view Finance Trust Bank mortgage records.',
      });
    }
    const accessCheck = await hasServerApprovedMortgageViewAccess(verified);
    if (!accessCheck.hasViewAccess) {
      return res.status(403).json({
        success: false,
        data: [],
        error: 'Access Restricted: View access is not yet authorized for your account.',
      });
    }
    const isBranchScopedViewer = Boolean(!verified.isSuperAdmin && !accessCheck.builtIn);
    if (isBranchScopedViewer && !doesServerGrantAllowBank(accessCheck, 'Finance Trust')) {
      return res.status(403).json({
        success: false,
        data: [],
        error: 'Access Restricted: Your account is not authorized to view Finance Trust Bank records.',
      });
    }

    const bearerToken = verified.bearerToken;
    const forceSync = String(req.query.sync || '') === '1' || String(req.query.force || '') === '1';
    const includeMetadata = String(req.query.includeMetadata || '') === '1';
    let list: any[] = Array.isArray((db as any).ftb_mortgages) ? (db as any).ftb_mortgages : [];
    let pbSynced = false;

    // Reconcile directly against PocketBase `ftb_mortgages` using lightweight watermark probe first
    const nowMs = Date.now();
    const isStale = nowMs - lastPbFtbMortgagesSyncAt > 5000;
    if (forceSync || list.length === 0 || isStale) {
      try {
        let shouldFullSync = forceSync || list.length === 0 || !lastPbFtbWatermark;
        if (!shouldFullSync) {
          const suToken = await getPbSuperuserToken();
          const probe = await pbProbeCollectionWatermark(FTB_PB_COLLECTION, bearerToken || suToken || '');
          if (probe.ok) {
            if (probe.watermark === lastPbFtbWatermark && probe.totalItems === list.length) {
              lastPbFtbMortgagesSyncAt = nowMs;
              pbSynced = true;
            } else {
              shouldFullSync = true;
            }
          } else {
            shouldFullSync = true;
          }
        }
        if (shouldFullSync) {
          const syncRes = await syncServerFtbFromPb(bearerToken, forceSync);
          if (syncRes.pbSynced && Array.isArray(syncRes.items)) {
            list = syncRes.items;
            pbSynced = true;
          } else if (forceSync) {
            list = [];
          }
        }
      } catch (syncErr) {
        console.warn('[GET /api/ftb-mortgages] Sync notice:', syncErr);
        if (forceSync) {
          list = [];
        }
      }
    } else if (!isFtbBgSyncInFlight && nowMs - lastPbFtbMortgagesSyncAt > 2000) {
      isFtbBgSyncInFlight = true;
      void (async () => {
        const suToken = await getPbSuperuserToken();
        const probe = await pbProbeCollectionWatermark(FTB_PB_COLLECTION, bearerToken || suToken || '');
        if (!probe.ok || probe.watermark !== lastPbFtbWatermark) {
          await syncServerFtbFromPb(bearerToken, false);
        } else {
          lastPbFtbMortgagesSyncAt = Date.now();
        }
      })()
        .catch(() => null)
        .finally(() => {
          isFtbBgSyncInFlight = false;
        });
    }

    const { search } = req.query;
    const normalizedAll = list.map((item) => normalizeServerFtbRecord(item));
    const branchScopedAll = isBranchScopedViewer
      ? normalizedAll.filter((rec) =>
          doesServerRecordMatchBranch(rec, verified.branchId, verified.branchName)
        )
      : normalizedAll;
    const effectiveQuery = isBranchScopedViewer
      ? {
          ...(req.query as Record<string, any>),
          mkOffice: '',
          firmBranch: '',
          firm_branch_station: '',
        }
      : (req.query as Record<string, any>);
    const {
      filtered: periodFiltered,
      availableYears,
      availableMkOffices: rawAvailableMkOffices,
      availableBankBranches,
    } = filterServerMortgageRecordsByPeriod(
      branchScopedAll,
      effectiveQuery,
      Array.isArray((db as any).branches) ? (db as any).branches : [],
      isBranchScopedViewer ? [] : getPersistedServerBankBranches(db, 'ftb')
    );
    const availableMkOffices = isBranchScopedViewer
      ? [verified.branchName]
      : rawAvailableMkOffices;
    let filtered = periodFiltered;

    if (search && String(search).trim()) {
      const q = String(search).trim().toLowerCase();
      filtered = filtered.filter((rec) =>
        [
          rec.prn,
          rec.borrower_name,
          rec.bank_branch_station,
          rec.firm_branch_station,
          rec.branch_name,
          rec.property_description,
          rec.status,
          rec.prn_status || rec.PRN_Status || rec.payment_status_prn,
          rec.settlement_ref,
          rec.settled_by,
          rec.month_sheet,
          rec.record_year,
          rec.comments,
        ].some((v) => String(v || '').toLowerCase().includes(q))
      );
    }

    let activeCount = 0;
    let settledCount = 0;
    let activeTotalLoan = 0;
    let settledTotalLoan = 0;
    filtered.forEach((rec) => {
      const loan = Number(rec.loan_amount ?? rec.facility_amount ?? 0) || 0;
      if (normalizeMortgageLifecycleStatus(rec.file_lifecycle_status) === 'settled') {
        settledCount += 1;
        settledTotalLoan += loan;
      } else {
        activeCount += 1;
        activeTotalLoan += loan;
      }
    });

    const lifecycleFilter = req.query.lifecycle
      ? normalizeMortgageLifecycleFilter(req.query.lifecycle, 'all')
      : 'all';
    if (lifecycleFilter !== 'all') {
      filtered = filtered.filter((rec) => matchesMortgageLifecycleFilter(rec, lifecycleFilter));
    }

    filtered.sort((a: any, b: any) =>
      String(b.created_at || b.created || '').localeCompare(String(a.created_at || a.created || ''))
    );

    const totalLoan = filtered.reduce(
      (sum, rec) => sum + (Number(rec.loan_amount ?? rec.facility_amount ?? 0) || 0),
      0
    );

    const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
    if (hasPagination) {
      const safePage = Math.max(1, Math.floor(Number(req.query.page) || 1));
      const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(req.query.limit) || 25)));
      const from = (safePage - 1) * safeLimit;
      const paged = filtered
        .slice(from, from + safeLimit)
        .map((rec) => (includeMetadata ? rec : stripHeavyMortgageMetadata(rec)));
      return res.json({
        success: true,
        data: paged,
        total: filtered.length,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.max(1, Math.ceil(filtered.length / safeLimit)),
        pbSynced,
        summary: {
          totalCount: filtered.length,
          totalLoan,
          activeCount,
          settledCount,
          activeTotalLoan,
          settledTotalLoan,
          availableYears,
          availableMkOffices,
          availableBankBranches,
        },
        collection: FTB_PB_COLLECTION,
      });
    }

    res.json({
      success: true,
      data: includeMetadata ? filtered : filtered.map((rec) => stripHeavyMortgageMetadata(rec)),
      total: filtered.length,
      pbSynced,
      summary: {
        totalCount: filtered.length,
        totalLoan,
        activeCount,
        settledCount,
        activeTotalLoan,
        settledTotalLoan,
        availableYears,
        availableMkOffices,
        availableBankBranches,
      },
      collection: FTB_PB_COLLECTION,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/ftb-mortgages/:id', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const accessCheck = await hasServerApprovedMortgageViewAccess(verified);
    if (!accessCheck.hasViewAccess) {
      return res.status(403).json({
        success: false,
        error: 'Access Restricted: View access is not yet authorized for your account.',
      });
    }
    const isBranchScopedViewer = Boolean(!verified.isSuperAdmin && !accessCheck.builtIn);
    if (isBranchScopedViewer && !doesServerGrantAllowBank(accessCheck, 'Finance Trust')) {
      return res.status(403).json({
        success: false,
        error: 'Access Restricted: Your account is not authorized to view Finance Trust Bank records.',
      });
    }
    const recordId = String(req.params.id || '').trim();
    if (!recordId) {
      return res.status(400).json({ success: false, error: 'Missing mortgage record ID.' });
    }
    const suToken = await getPbSuperuserToken();
    const effectiveToken = verified.bearerToken || suToken || '';
    if (effectiveToken) {
      let pbRes = await pbRequest<any>(
        `/api/collections/${encodeURIComponent(FTB_PB_COLLECTION)}/records/${encodeURIComponent(recordId)}`,
        { token: effectiveToken }
      );
      if (!pbRes.ok && pbRes.status !== 404 && suToken && effectiveToken !== suToken) {
        pbRes = await pbRequest<any>(
          `/api/collections/${encodeURIComponent(FTB_PB_COLLECTION)}/records/${encodeURIComponent(recordId)}`,
          { token: suToken }
        );
      }
      if (pbRes.status === 404) {
        const latestDb = readDatabase();
        const prevList: any[] = Array.isArray((latestDb as any).ftb_mortgages)
          ? (latestDb as any).ftb_mortgages
          : [];
        (latestDb as any).ftb_mortgages = prevList.filter((r) => String(r?.id) !== recordId);
        lastPbFtbWatermark = '';
        writeDatabase(latestDb);
        return res.status(404).json({ success: false, error: 'Mortgage record not found.' });
      }
      if (pbRes.ok && pbRes.data) {
        const norm = normalizeServerFtbRecord(pbRes.data);
        if (isBranchScopedViewer && !doesServerRecordMatchBranch(norm, verified.branchId, verified.branchName)) {
          return res.status(403).json({ success: false, error: 'Access Restricted to your assigned branch.' });
        }
        return res.json({ success: true, data: norm, collection: FTB_PB_COLLECTION });
      }
    }
    return res.status(404).json({ success: false, error: 'Mortgage record not found.' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/ftb-mortgages', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    if (!verified.canMutateFtbOrOpb) {
      return res.status(403).json({
        success: false,
        error:
          'Permission Denied: Only Super Admin or Esther Jean is permitted to create Finance Trust Bank mortgage records.',
      });
    }
    const bearerToken = verified.bearerToken;
    const payload = { ...(req.body || {}) };
    const alreadySavedToPb = Boolean(payload._clientCloudSaved) && isValidPbRecordIdServer(payload.id);
    delete payload._clientCloudSaved;

    const incomingBranchId = String(payload.branch_id || payload.branchId || '').trim();
    const incomingBranchName = String(
      payload.branch_name || payload.branchName || payload.firm_branch_station || ''
    ).trim();
    const targetBranch =
      incomingBranchId || incomingBranchName
        ? resolveCanonicalBranch(incomingBranchId, incomingBranchName)
        : resolveCanonicalBranch(verified.branchId, verified.branchName);

    const now = new Date().toISOString();
    const derivedPostPeriod = deriveServerMortgagePeriod(
      payload.date_of_instruction ?? payload.date_of_instructions ?? payload.instruction_date,
      payload.date_of_receipt,
      payload.month_sheet,
      payload.record_year
    );
    const existingFtbBranches = getPersistedServerBankBranches(db, 'ftb');
    const canonicalBankBranch = canonicalizeServerBankBranch(
      payload.bank_branch_station,
      existingFtbBranches
    );
    let record = normalizeServerFtbRecord({
      ...payload,
      bank_branch_station: canonicalBankBranch,
      id: payload.id || `ftb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      bank_name: FTB_CANONICAL_BANK,
      client_bank_name: FTB_CANONICAL_BANK,
      branch_id: targetBranch.id,
      branch_name: incomingBranchName || targetBranch.name,
      firm_branch_station: incomingBranchName || targetBranch.name,
      month_sheet: derivedPostPeriod.month_sheet,
      record_year: derivedPostPeriod.record_year || new Date().getFullYear(),
      created_at: payload.created_at || now,
      updated_at: now,
    });

    if (!record.borrower_name) {
      return res.status(400).json({ success: false, error: 'Client / Borrower Name is required.' });
    }

    let cloudSaved = alreadySavedToPb;
    let cloudError: string | undefined;

    if (!alreadySavedToPb) {
      const suToken = await getPbSuperuserToken();
      const pbRes = await pbWriteFtbWithFieldPruning(
        'POST',
        `/api/collections/${FTB_PB_COLLECTION}/records`,
        bearerToken,
        suToken,
        buildServerFtbPbPayload(record)
      );
      if (pbRes.ok && pbRes.data?.id) {
        record = normalizeServerFtbRecord({ ...record, ...pbRes.data, id: String(pbRes.data.id) });
        cloudSaved = true;
      } else {
        cloudError = formatServerFtbPbError(pbRes, 'Failed to write Finance Trust record to ftb_mortgages.');
      }
    }

    const currentList: any[] = Array.isArray((db as any).ftb_mortgages) ? (db as any).ftb_mortgages : [];
    const existingIdx = currentList.findIndex((item) => String(item.id) === String(record.id));
    if (existingIdx >= 0) {
      currentList[existingIdx] = { ...currentList[existingIdx], ...record };
    } else {
      currentList.unshift(record);
    }
    (db as any).ftb_mortgages = currentList;
    if (record.bank_branch_station) {
      rememberServerBankBranches(db, 'ftb', [record.bank_branch_station]);
    }
    writeDatabase(db);
    lastPbFtbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      data: record,
      cloudSaved,
      cloudError,
      collection: FTB_PB_COLLECTION,
      message: 'Finance Trust Bank record saved successfully.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.put('/api/ftb-mortgages/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const updates = { ...(req.body || {}) };
    const promotedClientId = isValidPbRecordIdServer(updates.id) ? String(updates.id) : id;
    const alreadySavedToPb = Boolean(updates._clientCloudSaved) && isValidPbRecordIdServer(promotedClientId);
    delete updates._clientCloudSaved;

    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    if (!verified.canMutateFtbOrOpb) {
      return res.status(403).json({
        success: false,
        error:
          'View-only access: Only Super Admin or Esther Jean is permitted to edit Finance Trust Bank mortgage records.',
      });
    }
    const bearerToken = verified.bearerToken;
    const currentList: any[] = Array.isArray((db as any).ftb_mortgages) ? (db as any).ftb_mortgages : [];
    const index = currentList.findIndex(
      (m) => String(m.id) === String(id) || String(m.id) === String(promotedClientId)
    );
    if (index === -1) {
      return res.status(404).json({ success: false, error: 'Finance Trust record not found.' });
    }

    const existing = currentList[index];
    const incomingBranchId = String(updates.branch_id || updates.branchId || '').trim();
    const incomingBranchName = String(
      updates.branch_name || updates.branchName || updates.firm_branch_station || ''
    ).trim();
    if (incomingBranchId || incomingBranchName) {
      const targetBranch = resolveCanonicalBranch(incomingBranchId, incomingBranchName);
      updates.branch_id = targetBranch.id;
      updates.branch_name = incomingBranchName || targetBranch.name;
    }

    const prevFtbPrn = normalizeServerFtbPrnString(existing?.prn ?? '');
    if ('prn' in updates) {
      updates.prn = normalizeServerFtbPrnString(updates.prn);
    }
    const effectiveFtbPrn = 'prn' in updates ? updates.prn : prevFtbPrn;
    if ('prn_status' in updates || 'prn' in updates) {
      const prnJustAdded = !prevFtbPrn && Boolean(effectiveFtbPrn);
      const explicitStatus =
        'prn_status' in updates
          ? updates.prn_status
          : prnJustAdded
            ? ''
            : existing?.prn_status || existing?.PRN_Status || existing?.payment_status_prn;
      const resolvedStatus = resolveServerEffectivePrnStatus(effectiveFtbPrn, explicitStatus);
      updates.prn_status = resolvedStatus;
      updates.payment_status_prn = resolvedStatus;
      updates.PRN_Status = resolvedStatus;
    }
    if ('bank_branch_station' in updates) {
      updates.bank_branch_station = canonicalizeServerBankBranch(
        updates.bank_branch_station,
        getPersistedServerBankBranches(db, 'ftb')
      );
    }
    // Keep settlement lifecycle strictly decoupled from normal record/payment edits
    delete updates.file_lifecycle_status;
    delete updates.settled_date;
    delete updates.settlement_ref;
    delete updates.settled_by;
    const incomingFtbMeta = { ...parseServerFtbMeta(updates.metadata) };
    delete incomingFtbMeta.file_lifecycle_status;
    delete incomingFtbMeta.settled_date;
    delete incomingFtbMeta.settlement_ref;
    delete incomingFtbMeta.settled_by;
    delete incomingFtbMeta.lifecycle_history;

    const mergedFtbMeta = {
      ...parseServerFtbMeta(existing?.metadata),
      ...incomingFtbMeta,
    };
    let updatedMerged = normalizeServerFtbRecord({
      ...existing,
      ...updates,
      metadata: mergedFtbMeta,
      id: promotedClientId,
      bank_name: FTB_CANONICAL_BANK,
      client_bank_name: FTB_CANONICAL_BANK,
      updated_at: new Date().toISOString(),
    });
    if (!updatedMerged.borrower_name) {
      return res.status(400).json({ success: false, error: 'Client / Borrower Name is required.' });
    }

    let cloudSaved = alreadySavedToPb;
    let cloudError: string | undefined;
    if (!alreadySavedToPb) {
      const suToken = await getPbSuperuserToken();
      const isExistingPbRecord = isValidPbRecordIdServer(promotedClientId);
      const pbRes = await pbWriteFtbWithFieldPruning(
        isExistingPbRecord ? 'PATCH' : 'POST',
        isExistingPbRecord
          ? `/api/collections/${FTB_PB_COLLECTION}/records/${encodeURIComponent(promotedClientId)}`
          : `/api/collections/${FTB_PB_COLLECTION}/records`,
        bearerToken,
        suToken,
        buildServerFtbPbPayload(updatedMerged)
      );
      if (pbRes.ok) {
        cloudSaved = true;
        if (pbRes.data?.id) {
          updatedMerged = normalizeServerFtbRecord({
            ...updatedMerged,
            ...pbRes.data,
            id: String(pbRes.data.id),
          });
        }
      } else {
        cloudError = formatServerFtbPbError(pbRes, 'Failed to update Finance Trust record in ftb_mortgages.');
      }
    }

    currentList[index] = updatedMerged;
    (db as any).ftb_mortgages = currentList;
    if (updatedMerged.bank_branch_station) {
      rememberServerBankBranches(db, 'ftb', [updatedMerged.bank_branch_station]);
    }
    writeDatabase(db);
    lastPbFtbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      data: currentList[index],
      cloudSaved,
      cloudError,
      collection: FTB_PB_COLLECTION,
      message: 'Finance Trust Bank record updated successfully.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/ftb-mortgages/:id/lifecycle', async (req: Request, res: Response) => {
  try {
    const recordId = String(req.params.id || '').trim();
    if (!recordId) {
      return res.status(400).json({ success: false, error: 'Missing mortgage record ID.' });
    }
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }

    const rawAction = String(req.body?.action || '').trim().toLowerCase();
    if (rawAction !== 'settle' && rawAction !== 'reopen') {
      return res.status(400).json({
        success: false,
        error: 'Invalid lifecycle action. Expected "settle" or "reopen".',
      });
    }
    if (rawAction === 'settle' && !verified.canMarkMortgageSettled) {
      return res.status(403).json({
        success: false,
        error:
          'Permission Denied: You are not authorized to mark Finance Trust Bank mortgage files as Settled.',
      });
    }
    if (rawAction === 'reopen' && !verified.canReopenSettledMortgage) {
      return res.status(403).json({
        success: false,
        error:
          'Permission Denied: Only Approvers, Managing Partner, or Super Admin can reopen a Settled mortgage file.',
      });
    }

    const suToken = await getPbSuperuserToken();
    const effectiveToken = verified.bearerToken || suToken || '';
    if (suToken && !ftbLifecycleSchemaEnsured) {
      ftbLifecycleSchemaEnsured = true;
      await bootstrapFtbMortgagesCollection(suToken).catch(() => null);
    }

    // Fetch latest authoritative record (with full metadata/payment_history) from PocketBase first
    let baseRecord: Record<string, any> | null = null;
    if (effectiveToken && isValidPbRecordIdServer(recordId)) {
      let pbFetch = await pbRequest<any>(
        `/api/collections/${encodeURIComponent(FTB_PB_COLLECTION)}/records/${encodeURIComponent(recordId)}`,
        { token: effectiveToken }
      );
      if (!pbFetch.ok && pbFetch.status !== 404 && suToken && effectiveToken !== suToken) {
        pbFetch = await pbRequest<any>(
          `/api/collections/${encodeURIComponent(FTB_PB_COLLECTION)}/records/${encodeURIComponent(recordId)}`,
          { token: suToken }
        );
      }
      if (pbFetch.status === 404) {
        return res.status(404).json({ success: false, error: 'Finance Trust mortgage record not found.' });
      }
      if (pbFetch.ok && pbFetch.data) {
        baseRecord = normalizeServerFtbRecord(pbFetch.data);
      }
    }

    const currentList: any[] = Array.isArray((db as any).ftb_mortgages) ? (db as any).ftb_mortgages : [];
    const existingIdx = currentList.findIndex((m) => String(m?.id) === recordId);
    if (!baseRecord && existingIdx >= 0) {
      baseRecord = normalizeServerFtbRecord(currentList[existingIdx]);
    }
    if (!baseRecord) {
      return res.status(404).json({ success: false, error: 'Finance Trust mortgage record not found.' });
    }

    const sanitized = sanitizeSettlementPayload(req.body || {});
    const nowIso = new Date().toISOString();
    const actorLabel = verified.name || verified.email || 'Authorized Staff';
    const prevLifecycle = extractMortgageLifecycleState(baseRecord);
    const nextStatus: MortgageFileLifecycleStatus = rawAction === 'settle' ? 'settled' : 'active';

    const newEvent: MortgageLifecycleEvent = {
      id: createLifecycleEventId(),
      action: rawAction,
      from_status: prevLifecycle.file_lifecycle_status,
      to_status: nextStatus,
      date: rawAction === 'settle' ? sanitized.settled_date : nowIso.slice(0, 10),
      settlement_ref: rawAction === 'settle' ? sanitized.settlement_ref : prevLifecycle.settlement_ref || '',
      actor_name: actorLabel,
      actor_email: verified.email || '',
      actor_role: verified.roleTitle || verified.role || '',
      reason: sanitized.reason || undefined,
      due_balance_at_action: computeDueBalance(baseRecord.grand_total, baseRecord.amount_paid),
      recorded_at: nowIso,
    };

    const nextHistory = [...prevLifecycle.lifecycle_history, newEvent];
    const existingMeta = parseServerFtbMeta(baseRecord.metadata);
    let updatedRecord = normalizeServerFtbRecord({
      ...baseRecord,
      file_lifecycle_status: nextStatus,
      settled_date: rawAction === 'settle' ? sanitized.settled_date : '',
      settlement_ref: rawAction === 'settle' ? sanitized.settlement_ref : '',
      settled_by: rawAction === 'settle' ? actorLabel : '',
      metadata: {
        ...existingMeta,
        file_lifecycle_status: nextStatus,
        settled_date: rawAction === 'settle' ? sanitized.settled_date : '',
        settlement_ref: rawAction === 'settle' ? sanitized.settlement_ref : '',
        settled_by: rawAction === 'settle' ? actorLabel : '',
        lifecycle_history: nextHistory,
      },
      updated_at: nowIso,
    });

    let cloudSaved = false;
    let cloudError: string | undefined;
    if (isValidPbRecordIdServer(recordId)) {
      const pbRes = await pbWriteFtbWithFieldPruning(
        'PATCH',
        `/api/collections/${FTB_PB_COLLECTION}/records/${encodeURIComponent(recordId)}`,
        verified.bearerToken,
        suToken,
        buildServerFtbPbPayload(updatedRecord)
      );
      if (pbRes.ok) {
        cloudSaved = true;
        if (pbRes.data?.id) {
          updatedRecord = normalizeServerFtbRecord({
            ...updatedRecord,
            ...pbRes.data,
            file_lifecycle_status: nextStatus,
            settled_date: updatedRecord.settled_date,
            settlement_ref: updatedRecord.settlement_ref,
            settled_by: updatedRecord.settled_by,
            metadata: {
              ...parseServerFtbMeta(pbRes.data?.metadata),
              ...updatedRecord.metadata,
            },
            id: String(pbRes.data.id),
          });
        }
      } else {
        cloudError = formatServerFtbPbError(
          pbRes,
          'Failed to sync Finance Trust settlement status to ftb_mortgages.'
        );
      }
    }

    if (existingIdx >= 0) {
      currentList[existingIdx] = updatedRecord;
    } else {
      currentList.unshift(updatedRecord);
    }
    (db as any).ftb_mortgages = currentList;
    const auditLogs: any[] = Array.isArray((db as any).audit_logs) ? (db as any).audit_logs : [];
    auditLogs.unshift({
      id: createLifecycleEventId(),
      collection: FTB_PB_COLLECTION,
      record_id: updatedRecord.id,
      borrower_name: updatedRecord.borrower_name,
      prn: updatedRecord.prn,
      action: rawAction === 'settle' ? 'FTB_MORTGAGE_MARKED_SETTLED' : 'FTB_MORTGAGE_REOPENED_ACTIVE',
      performed_by: actorLabel,
      user_id: verified.id || null,
      user_email: verified.email || null,
      user_role: verified.roleTitle || verified.role,
      branch: updatedRecord.firm_branch_station || verified.branchName,
      changes: newEvent,
      created_at: nowIso,
    });
    (db as any).audit_logs = auditLogs.slice(0, 2000);
    writeDatabase(db);
    lastPbFtbMortgagesSyncAt = Date.now();
    lastPbFtbWatermark = '';

    if (effectiveToken && !knownMissingPbCollections.has('audit_logs')) {
      const auditRes = await pbRequest('/api/collections/audit_logs/records', {
        method: 'POST',
        token: effectiveToken,
        body: {
          case_id: null,
          case_number: updatedRecord.prn || updatedRecord.id,
          action: rawAction === 'settle' ? 'FTB_MORTGAGE_MARKED_SETTLED' : 'FTB_MORTGAGE_REOPENED_ACTIVE',
          performed_by: actorLabel,
          user_id: verified.id || null,
          user_email: verified.email || null,
          user_role: verified.roleTitle || verified.role,
          branch: updatedRecord.firm_branch_station || verified.branchName,
          changes: newEvent,
        },
      }).catch(() => null);
      if (
        auditRes &&
        (auditRes.status === 404 ||
          String(auditRes.error || '').toLowerCase().includes('missing collection context'))
      ) {
        knownMissingPbCollections.add('audit_logs');
      }
    }

    return res.json({
      success: true,
      data: updatedRecord,
      cloudSaved,
      cloudError,
      event: newEvent,
      collection: FTB_PB_COLLECTION,
      message:
        rawAction === 'settle'
          ? 'Finance Trust Bank mortgage file marked as Settled.'
          : 'Finance Trust Bank mortgage file reopened to Active.',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Unable to update lifecycle status.' });
  }
});

app.delete('/api/ftb-mortgages/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    if (!verified.canMutateFtbOrOpb) {
      return res.status(403).json({
        success: false,
        error:
          'View-only access: Only Super Admin or Esther Jean is permitted to delete Finance Trust Bank mortgage records.',
      });
    }
    const bearerToken = verified.bearerToken;
    const currentList: any[] = Array.isArray((db as any).ftb_mortgages) ? (db as any).ftb_mortgages : [];

    if (isValidPbRecordIdServer(id)) {
      const suToken = await getPbSuperuserToken();
      const delToken = bearerToken || suToken || '';
      if (delToken) {
        const delRes = await pbRequest(
          `/api/collections/${FTB_PB_COLLECTION}/records/${encodeURIComponent(id)}`,
          { method: 'DELETE', token: delToken }
        );
        if (
          !delRes.ok &&
          suToken &&
          delToken !== suToken &&
          (delRes.status === 401 || delRes.status === 403 || delRes.status === 404)
        ) {
          await pbRequest(
            `/api/collections/${FTB_PB_COLLECTION}/records/${encodeURIComponent(id)}`,
            { method: 'DELETE', token: suToken }
          );
        }
      }
    }

    (db as any).ftb_mortgages = currentList.filter((m) => String(m.id) !== String(id));
    writeDatabase(db);
    lastPbFtbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      collection: FTB_PB_COLLECTION,
      message: 'Finance Trust Bank record deleted successfully.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/ftb-mortgages/batch', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    if (!verified.canMutateFtbOrOpb) {
      return res.status(403).json({
        success: false,
        error:
          'Forbidden: Only Super Admin or Esther Jean is permitted to import Finance Trust Bank mortgage records.',
      });
    }
    const actor = verified;
    const bearerToken = verified.bearerToken;
    const verifiedPbImporter = verified.pbUser;

    const { records } = req.body;
    if (!Array.isArray(records) || records.length === 0) {
      return res.status(400).json({ success: false, error: 'Records array is required.' });
    }

    const currentFtb: any[] = Array.isArray((db as any).ftb_mortgages) ? (db as any).ftb_mortgages : [];
    const suToken = verifiedPbImporter ? await getPbSuperuserToken() : null;
    const now = new Date().toISOString();

    const normalizedIncoming: any[] = [];
    let pbSavedCount = 0;
    let pbFailedCount = 0;
    const pbErrors: Array<{ rowIndex: number; clientName: string; error: string }> = [];

    const expandedIncoming: any[] = [];
    for (let idx = 0; idx < records.length; idx += 1) {
      const r = records[idx] || {};
      const rowIndex = Number(r._rowIndex || idx + 1);
      const rawPrnVal = r.prn ?? r.PRN ?? r.mortgage_no ?? r.rim_no ?? '';
      const shouldSplit = r._splitSlashPrns !== false && !r._alreadySplitPrn;
      const prnParts = shouldSplit ? splitServerFtbPrns(rawPrnVal) : [];
      if (shouldSplit && prnParts.length > 1) {
        prnParts.forEach((singlePrn) => {
          expandedIncoming.push({
            ...r,
            prn: singlePrn,
            _rowIndex: rowIndex,
          });
        });
      } else {
        expandedIncoming.push({
          ...r,
          prn: normalizeServerFtbPrnString(rawPrnVal),
          _rowIndex: rowIndex,
        });
      }
    }

    const knownFtbBranches = getPersistedServerBankBranches(db, 'ftb');
    for (let idx = 0; idx < expandedIncoming.length; idx += 1) {
      const {
        _clientCloudSaved,
        _importAction,
        _filledFields,
        _rowIndex,
        _alreadySplitPrn,
        _splitSlashPrns,
        _splitPart,
        _splitTotal,
        _sourceRowNumber,
        _originalPrn,
        ...cleanSource
      } = expandedIncoming[idx] || {};
      const rowIndex = Number(_rowIndex || idx + 1);
      const alreadySavedToPb = Boolean(_clientCloudSaved) && isValidPbRecordIdServer(cleanSource.id);
      const isUpdateAction = _importAction === 'update' && isValidPbRecordIdServer(cleanSource.id);

      const branchMeta = resolveCanonicalBranch(
        cleanSource.branch_id || cleanSource.branchId || actor.branchId,
        cleanSource.branch_name || cleanSource.branchName || cleanSource.firm_branch_station || actor.branchName
      );
      const resolvedPrn = normalizeServerFtbPrnString(
        cleanSource.prn ?? cleanSource.PRN ?? cleanSource.mortgage_no ?? cleanSource.rim_no ?? ''
      );
      const resolvedBorrower = String(cleanSource.borrower_name ?? cleanSource.client_name ?? '').trim();
      const resolvedBranchName = String(
        cleanSource.branch_name || cleanSource.firm_branch_station || branchMeta.name
      ).trim();
      const canonicalBatchBankBranch = canonicalizeServerBankBranch(
        cleanSource.bank_branch_station,
        knownFtbBranches
      );
      if (
        canonicalBatchBankBranch &&
        !knownFtbBranches.some((b) => b.toLowerCase() === canonicalBatchBankBranch.toLowerCase())
      ) {
        knownFtbBranches.push(canonicalBatchBankBranch);
      }

      if (!resolvedBorrower) {
        pbFailedCount += 1;
        pbErrors.push({
          rowIndex,
          clientName: `Row ${rowIndex}`,
          error: 'Borrower Name is required.',
        });
        continue;
      }

      const resolvedDateInstruction = String(
        cleanSource.date_of_instruction ??
          cleanSource.date_of_instructions ??
          cleanSource.instruction_date ??
          cleanSource.date_of_receipt ??
          ''
      ).trim();
      const derivedBatchPeriod = deriveServerMortgagePeriod(
        resolvedDateInstruction,
        cleanSource.date_of_receipt,
        cleanSource.month_sheet,
        cleanSource.record_year
      );

      let rec = normalizeServerFtbRecord({
        ...cleanSource,
        bank_branch_station: canonicalBatchBankBranch,
        id: cleanSource.id || `ftb-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
        bank_name: FTB_CANONICAL_BANK,
        client_bank_name: FTB_CANONICAL_BANK,
        prn: resolvedPrn,
        borrower_name: resolvedBorrower,
        date_of_instruction: resolvedDateInstruction,
        date_of_receipt: String(cleanSource.date_of_receipt ?? resolvedDateInstruction).trim(),
        branch_id: branchMeta.id,
        branch_name: resolvedBranchName,
        firm_branch_station: String(cleanSource.firm_branch_station || resolvedBranchName).trim(),
        status: normalizeServerFtbStatus(cleanSource.status, Boolean(cleanSource.date_of_return)),
        month_sheet: derivedBatchPeriod.month_sheet,
        record_year: derivedBatchPeriod.record_year || new Date().getFullYear(),
        created_at: cleanSource.created_at || now,
        updated_at: now,
      });

      if (alreadySavedToPb) {
        pbSavedCount += 1;
      } else {
        const pbRes = isUpdateAction
          ? await pbWriteFtbWithFieldPruning(
              'PATCH',
              `/api/collections/${FTB_PB_COLLECTION}/records/${encodeURIComponent(rec.id)}`,
              bearerToken,
              suToken,
              buildServerFtbPbPayload(rec)
            )
          : await pbWriteFtbWithFieldPruning(
              'POST',
              `/api/collections/${FTB_PB_COLLECTION}/records`,
              bearerToken,
              suToken,
              buildServerFtbPbPayload(rec)
            );
        if (pbRes.ok && pbRes.data?.id) {
          pbSavedCount += 1;
          rec = normalizeServerFtbRecord({ ...rec, ...pbRes.data, id: String(pbRes.data.id) });
        } else {
          pbFailedCount += 1;
          pbErrors.push({
            rowIndex,
            clientName: resolvedBorrower || `Row ${rowIndex}`,
            error: formatServerFtbPbError(pbRes, 'Failed to write Finance Trust record to ftb_mortgages.'),
          });
        }
      }

      normalizedIncoming.push(rec);
    }

    const merged = [...currentFtb];
    const idIndexMap = new Map<string, number>();
    merged.forEach((item, i) => {
      if (item?.id) idIndexMap.set(String(item.id), i);
    });
    const newItems: any[] = [];
    normalizedIncoming.forEach((item) => {
      const key = String(item.id);
      const existingIdx = idIndexMap.get(key);
      if (existingIdx !== undefined) {
        merged[existingIdx] = { ...merged[existingIdx], ...item };
      } else {
        newItems.push(item);
      }
    });

    (db as any).ftb_mortgages = [...newItems, ...merged];
    rememberServerBankBranches(
      db,
      'ftb',
      normalizedIncoming.map((item) => item?.bank_branch_station)
    );
    writeDatabase(db);
    lastPbFtbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      collection: FTB_PB_COLLECTION,
      count: normalizedIncoming.length,
      pbSavedCount,
      pbFailedCount,
      pbErrors: pbErrors.slice(0, 25),
      cloudSaved: pbFailedCount === 0 && pbSavedCount > 0,
      records: normalizedIncoming,
      message:
        pbFailedCount === 0
          ? `Successfully synced ${pbSavedCount} Finance Trust records to ftb_mortgages.`
          : `Synced ${pbSavedCount} of ${normalizedIncoming.length} Finance Trust records (${pbFailedCount} failed).`,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/ftb-mortgages/bootstrap', async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedUser = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
    if (!verifiedUser) {
      return res.status(401).json({ success: false, error: 'Valid authenticated session required.' });
    }
    const roleMeta = resolveCanonicalRole(
      verifiedUser.role_id || verifiedUser.role,
      verifiedUser.role_title,
      verifiedUser.is_super_admin,
      verifiedUser.email
    );
    if (!roleMeta.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Only a Super Admin can bootstrap the ftb_mortgages collection.',
      });
    }
    const suToken = await getPbSuperuserToken();
    if (!suToken) {
      return res.status(412).json({
        success: false,
        error:
          'Server environment variables POCKETBASE_ADMIN_EMAIL and POCKETBASE_ADMIN_PASSWORD are not configured.',
      });
    }
    const result = await bootstrapFtbMortgagesCollection(suToken);
    if (!result.ok) {
      return res.status(502).json({ success: false, ...result });
    }
    return res.json({ success: true, collection: FTB_PB_COLLECTION, ...result });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to bootstrap ftb_mortgages.' });
  }
});

// ==============================================================================
// Independent Opportunity Bank (OPB) Mortgage API Routes (`opb_mortgages`)
// Completely separated from Centenary Bank (`mortgage_cases`) and FTB (`ftb_mortgages`)
// ==============================================================================
const OPB_PB_COLLECTION = 'opb_mortgages';
const OPB_CANONICAL_BANK = 'Opportunity Bank';
let lastPbOpbMortgagesSyncAt = 0;

function parseServerOpbMeta(raw: any): Record<string, any> {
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

const OPB_TYPE_OF_MORTGAGE_VALUES = [
  'Fresh mortgage',
  'Further charge',
  'Third party mortgage',
  'Mortgage & Release',
] as const;

const OPB_PAYMENT_STATUS_VALUES = ['Paid', 'Unpaid', 'Partially Paid'] as const;
const OPB_CORE_REQUIRED_FIELDS = new Set(['borrower_name', 'branch_id']);

function toServerOpbNum(val: any): number {
  if (val === null || val === undefined || val === '') return 0;
  const n = typeof val === 'number' ? val : parseFloat(String(val).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
}

function formatExactServerOpbPrn(raw: any): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return '';
    if (Math.abs(raw) < 1e21 && Number.isInteger(raw)) {
      return raw.toFixed(0);
    }
    return expandServerFtbScientificString(String(raw));
  }
  const cleaned = String(raw).replace(/\u00a0/g, ' ').trim();
  if (!cleaned) return '';
  if (/^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(cleaned)) {
    return expandServerFtbScientificString(cleaned);
  }
  if (/^\d+\.0+$/.test(cleaned)) {
    return cleaned.replace(/\.0+$/, '');
  }
  return cleaned;
}

function splitServerOpbPrns(raw: any): string[] {
  if (raw === null || raw === undefined) return [];
  if (typeof raw === 'number') {
    const single = formatExactServerOpbPrn(raw);
    return single && !isServerPlaceholderPrn(single) ? [single] : [];
  }
  const str = String(raw).replace(/\u00a0/g, ' ').trim();
  if (!str || isServerPlaceholderPrn(str)) return [];
  const sanitized = str.replace(/(^|[/,;\n\s])n\s*\/\s*a(?=$|[/,;\n\s])/gi, '$1');
  if (!sanitized.includes('/')) {
    const single = formatExactServerOpbPrn(sanitized);
    return single && !isServerPlaceholderPrn(single) ? [single] : [];
  }
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const segment of sanitized.split('/')) {
    const formatted = formatExactServerOpbPrn(segment);
    if (formatted && !isServerPlaceholderPrn(formatted) && !seen.has(formatted)) {
      seen.add(formatted);
      parts.push(formatted);
    }
  }
  return parts;
}

function normalizeServerOpbPrnString(raw: any): string {
  return splitServerOpbPrns(raw).join(' / ');
}

function normalizeServerOpbTypeOfMortgage(rawType?: any): string {
  const clean = String(rawType ?? '').trim();
  if (!clean) return '';
  const presetMatch = OPB_TYPE_OF_MORTGAGE_VALUES.find(
    (opt) => opt.toLowerCase() === clean.toLowerCase()
  );
  return presetMatch || clean;
}

function normalizeServerOpbPaymentStatus(
  rawStatus?: any,
  amountPaid = 0,
  grandTotal = 0,
  dateOfPayment = ''
): 'Paid' | 'Unpaid' | 'Partially Paid' {
  const clean = String(rawStatus ?? '').trim().toLowerCase();
  if (clean === 'paid' || clean === 'fully paid' || clean === 'settled') return 'Paid';
  if (
    clean === 'partially paid' ||
    clean === 'partial' ||
    clean === 'part paid' ||
    clean === 'partially_paid' ||
    clean.includes('partial')
  ) {
    return 'Partially Paid';
  }
  if (clean === 'unpaid' || clean === 'not paid' || clean === 'pending payment') return 'Unpaid';
  if (amountPaid > 0) {
    return grandTotal > 0 && amountPaid < grandTotal ? 'Partially Paid' : 'Paid';
  }
  if (String(dateOfPayment || '').trim()) return 'Paid';
  return 'Unpaid';
}

function normalizeServerOpbRecord(raw: any): Record<string, any> {
  const meta = parseServerOpbMeta(raw?.metadata);
  const bsd = parseServerOpbMeta(raw?.bank_specific_data || meta.bank_specific_data);
  const created = raw?.created_at || raw?.created || new Date().toISOString();
  const updated = raw?.updated_at || raw?.updated || created;

  const dateOfReturn = String(raw?.date_of_return ?? meta.date_of_return ?? '').trim();
  const dateOfPayment = String(raw?.date_of_payment ?? meta.date_of_payment ?? '').trim();
  const stampDuty = toServerOpbNum(raw?.stamp_duty ?? meta.stamp_duty);
  const extraCopies = toServerOpbNum(raw?.extra_copies ?? meta.extra_copies);
  const registrationFee = toServerOpbNum(raw?.registration_fee ?? meta.registration_fee);
  const otherFees = toServerOpbNum(raw?.other_fees ?? meta.other_fees);
  const bankCharges = toServerOpbNum(raw?.bank_charges ?? meta.bank_charges);
  const transport = toServerOpbNum(raw?.transport ?? meta.transport);
  const computedDisb = stampDuty + extraCopies + registrationFee + otherFees + bankCharges + transport;
  const hasRawTotalDisb =
    raw?.total_disbursements !== undefined &&
    raw?.total_disbursements !== null &&
    raw?.total_disbursements !== '';
  const hasMetaTotalDisb =
    meta.total_disbursements !== undefined &&
    meta.total_disbursements !== null &&
    meta.total_disbursements !== '';
  const explicitTotalDisb = hasRawTotalDisb
    ? toServerOpbNum(raw.total_disbursements)
    : hasMetaTotalDisb
      ? toServerOpbNum(meta.total_disbursements)
      : null;
  const totalDisbursements =
    explicitTotalDisb !== null && (explicitTotalDisb > 0 || computedDisb === 0)
      ? explicitTotalDisb
      : computedDisb;
  const legalFees = toServerOpbNum(raw?.legal_fees ?? meta.legal_fees);
  const vat18 =
    raw?.vat_18 !== undefined || meta.vat_18 !== undefined
      ? toServerOpbNum(raw?.vat_18 ?? meta.vat_18)
      : Math.round(legalFees * 0.18);
  const grandTotal =
    raw?.grand_total !== undefined || meta.grand_total !== undefined
      ? toServerOpbNum(raw?.grand_total ?? meta.grand_total)
      : totalDisbursements + legalFees + vat18;

  const amountPaid = toServerOpbNum(raw?.amount_paid ?? meta.amount_paid ?? bsd.amount_paid);
  const typeOfMortgage = normalizeServerOpbTypeOfMortgage(
    raw?.type_of_mortgage ?? meta.type_of_mortgage ?? bsd.type_of_mortgage ?? ''
  );
  const statusOfPayment = normalizeServerOpbPaymentStatus(
    raw?.status_of_payment ??
      meta.status_of_payment ??
      bsd.status_of_payment ??
      raw?.payment_status ??
      meta.payment_status ??
      raw?.status ??
      meta.status,
    amountPaid,
    grandTotal,
    dateOfPayment
  );

  const firmBranch = String(
    raw?.firm_branch_station ?? meta.firm_branch_station ?? raw?.branch_name ?? meta.branch_name ?? ''
  ).trim();
  const prn = normalizeServerOpbPrnString(raw?.prn ?? meta.prn ?? '');
  const borrowerName = String(
    raw?.borrower_name ?? meta.borrower_name ?? raw?.client_name ?? meta.client_name ?? ''
  ).trim();
  const dateOfInstruction = String(
    raw?.date_of_instruction ??
      raw?.date_of_instructions ??
      raw?.instruction_date ??
      meta.date_of_instruction ??
      raw?.date_of_receipt ??
      meta.date_of_receipt ??
      ''
  ).trim();
  const dateOfReceipt = String(
    raw?.date_of_receipt ?? meta.date_of_receipt ?? dateOfInstruction
  ).trim();
  const derivedPeriod = deriveServerMortgagePeriod(
    dateOfInstruction,
    dateOfReceipt,
    raw?.month_sheet ?? meta.month_sheet,
    raw?.record_year ?? meta.record_year
  );
  const yearVal =
    derivedPeriod.record_year ||
    (created ? new Date(created).getFullYear() : new Date().getFullYear());

  const dueBalance = computeDueBalance(grandTotal, amountPaid);
  const paymentHistory = normalizePaymentHistory(
    meta.payment_history ?? raw?.payment_history,
    grandTotal,
    amountPaid
  );
  const lifecycle = extractMortgageLifecycleState({ ...raw, metadata: meta });
  const { statutory_disbursements: _ignoredStat, ...restRaw } = raw || {};
  const { statutory_disbursements: _ignoredMetaStat, ...cleanMeta } = meta;
  const normalizedMeta: Record<string, any> = {
    ...cleanMeta,
    due_balance: dueBalance,
    file_lifecycle_status: lifecycle.file_lifecycle_status,
    settled_date: lifecycle.settled_date,
    settlement_ref: lifecycle.settlement_ref,
    settled_by: lifecycle.settled_by,
    ...(lifecycle.lifecycle_history.length > 0 ? { lifecycle_history: lifecycle.lifecycle_history } : {}),
    ...(paymentHistory.length > 0 ? { payment_history: paymentHistory } : {}),
  };

  return {
    ...cleanMeta,
    ...restRaw,
    id: String(raw?.id || ''),
    bank_name: OPB_CANONICAL_BANK,
    client_bank_name: OPB_CANONICAL_BANK,
    record_year: yearVal,
    month_sheet: derivedPeriod.month_sheet,
    date_of_instruction: dateOfInstruction,
    date_of_receipt: dateOfReceipt,
    bank_branch_station: String(raw?.bank_branch_station ?? meta.bank_branch_station ?? '').trim(),
    firm_branch_station: firmBranch,
    branch_id: String(raw?.branch_id ?? meta.branch_id ?? '').trim(),
    branch_name: String(raw?.branch_name ?? meta.branch_name ?? firmBranch).trim(),
    prn,
    borrower_name: borrowerName,
    property_description: String(
      raw?.property_description ?? meta.property_description ?? ''
    ).trim(),
    loan_amount: toServerOpbNum(raw?.loan_amount ?? meta.loan_amount),
    type_of_mortgage: typeOfMortgage,
    stamp_duty: stampDuty,
    extra_copies: extraCopies,
    registration_fee: registrationFee,
    other_fees: otherFees,
    bank_charges: bankCharges,
    transport,
    total_disbursements: totalDisbursements,
    legal_fees: legalFees,
    vat_18: vat18,
    grand_total: grandTotal,
    amount_paid: amountPaid,
    due_balance: dueBalance,
    status_of_payment: statusOfPayment,
    file_lifecycle_status: lifecycle.file_lifecycle_status,
    settled_date: lifecycle.settled_date,
    settlement_ref: lifecycle.settlement_ref,
    settled_by: lifecycle.settled_by,
    prn_status: resolveServerEffectivePrnStatus(
      prn,
      raw?.prn_status ||
        raw?.PRN_Status ||
        raw?.payment_status_prn ||
        meta.prn_status ||
        meta.PRN_Status ||
        meta.payment_status_prn ||
        bsd.prn_status ||
        bsd.PRN_Status ||
        bsd.payment_status_prn
    ),
    date_of_payment: dateOfPayment,
    date_of_return: dateOfReturn,
    comments: String(
      raw?.comments ||
        raw?.remarks ||
        raw?.comments_remarks ||
        raw?.notes ||
        meta.comments ||
        meta.remarks ||
        meta.comments_remarks ||
        meta.notes ||
        bsd.comments ||
        bsd.remarks ||
        bsd.notes ||
        ''
    ).trim(),
    department: String(raw?.department ?? meta.department ?? 'Banking & Securities').trim(),
    assigned_lawyer_name: String(raw?.assigned_lawyer_name ?? meta.assigned_lawyer_name ?? '').trim(),
    assigned_lawyer_id: String(raw?.assigned_lawyer_id ?? meta.assigned_lawyer_id ?? '').trim(),
    metadata: normalizedMeta,
    ...(Object.keys(bsd).length > 0 ? { bank_specific_data: bsd } : {}),
    created_at: created,
    updated_at: updated,
  };
}

function buildServerOpbPbPayload(record: Record<string, any>): Record<string, any> {
  const norm = normalizeServerOpbRecord(record);
  const existingMeta = parseServerOpbMeta(record?.metadata);
  const {
    statutory_disbursements: _ignoredMetaStat,
    status: _ignoredMetaStatus,
    payment_status_prn: _legacyPrnStatus,
    PRN_Status: _legacyUpperPrnStatus,
    remarks: _ignoredMetaRemarks,
    comments_remarks: _ignoredMetaCommentsRemarks,
    notes: _ignoredMetaNotes,
    ...cleanMeta
  } = existingMeta;

  const structuredFields = {
    bank_name: OPB_CANONICAL_BANK,
    record_year: norm.record_year,
    month_sheet: norm.month_sheet,
    date_of_instruction: norm.date_of_instruction || norm.date_of_receipt || '',
    date_of_receipt: norm.date_of_receipt || norm.date_of_instruction || '',
    bank_branch_station: norm.bank_branch_station,
    firm_branch_station: norm.firm_branch_station,
    branch_id: norm.branch_id,
    branch_name: norm.branch_name,
    prn: norm.prn,
    borrower_name: norm.borrower_name,
    property_description: norm.property_description,
    loan_amount: norm.loan_amount,
    type_of_mortgage: norm.type_of_mortgage,
    stamp_duty: norm.stamp_duty,
    extra_copies: norm.extra_copies,
    registration_fee: norm.registration_fee,
    other_fees: norm.other_fees,
    bank_charges: norm.bank_charges,
    transport: norm.transport,
    total_disbursements: norm.total_disbursements,
    legal_fees: norm.legal_fees,
    vat_18: norm.vat_18,
    grand_total: norm.grand_total,
    amount_paid: norm.amount_paid,
    due_balance: norm.due_balance,
    status_of_payment: norm.status_of_payment,
    file_lifecycle_status: normalizeMortgageLifecycleStatus(norm.file_lifecycle_status),
    settled_date: norm.settled_date || '',
    settlement_ref: norm.settlement_ref || '',
    settled_by: norm.settled_by || '',
    prn_status: norm.prn_status || '',
    date_of_payment: norm.date_of_payment,
    date_of_return: norm.date_of_return,
    comments: norm.comments,
    department: norm.department || 'Banking & Securities',
    assigned_lawyer_name: norm.assigned_lawyer_name || '',
    assigned_lawyer_id: norm.assigned_lawyer_id || '',
  };

  const normalizedHistory = normalizePaymentHistory(
    existingMeta.payment_history ?? record?.payment_history ?? norm.metadata?.payment_history,
    norm.grand_total,
    norm.amount_paid
  );
  const lifecycleState = extractMortgageLifecycleState({
    ...norm,
    metadata: { ...cleanMeta, ...(norm.metadata || {}) },
  });

  return {
    ...structuredFields,
    metadata: {
      ...cleanMeta,
      ...structuredFields,
      payment_history: normalizedHistory,
      lifecycle_history: lifecycleState.lifecycle_history,
    },
  };
}

async function pbWriteOpbWithFieldPruning(
  method: 'POST' | 'PATCH',
  apiPath: string,
  userToken: string,
  suToken: string | null,
  body: Record<string, any>
): Promise<{ ok: boolean; status: number; data: any }> {
  const tryWithToken = async (token: string) => {
    const attemptBody: Record<string, any> = { ...body };
    let res: { ok: boolean; status: number; data: any } = { ok: false, status: 0, data: null };
    let triedRelaxPrn = false;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      res = await pbRequest(apiPath, { method, token, body: attemptBody });
      if (res.ok) return res;
      const fieldErrors = res.data?.data;
      if (res.status === 400 && fieldErrors && typeof fieldErrors === 'object') {
        const badKeys = Object.keys(fieldErrors);
        if (
          fieldErrors.prn &&
          String(fieldErrors.prn?.code || '').toLowerCase() === 'validation_required'
        ) {
          if (suToken && !triedRelaxPrn) {
            triedRelaxPrn = true;
            const bootRes = await bootstrapOpbMortgagesCollection(suToken);
            if (bootRes.ok) continue;
          }
          break;
        }
        if (badKeys.some((k) => OPB_CORE_REQUIRED_FIELDS.has(k))) {
          break;
        }
        let pruned = false;
        for (const k of badKeys) {
          if (k === 'prn') continue;
          if (k in attemptBody) {
            delete attemptBody[k];
            pruned = true;
          }
        }
        if (pruned && Object.keys(attemptBody).length > 0) continue;
      }
      break;
    }
    return res;
  };

  if (userToken) {
    const first = await tryWithToken(userToken);
    if (first.ok) return first;
    if (suToken && (first.status === 401 || first.status === 403 || first.status === 404)) {
      return await tryWithToken(suToken);
    }
    return first;
  }
  if (suToken) {
    return await tryWithToken(suToken);
  }
  return { ok: false, status: 401, data: { message: 'Missing authentication token for opb_mortgages.' } };
}

const OPB_PB_BOOTSTRAP_FIELDS: Array<Record<string, any>> = [
  { name: 'bank_name', type: 'text', required: false },
  { name: 'record_year', type: 'number', required: false, onlyInt: true },
  { name: 'month_sheet', type: 'text', required: false },
  { name: 'date_of_instruction', type: 'text', required: false },
  { name: 'date_of_receipt', type: 'text', required: false },
  { name: 'bank_branch_station', type: 'text', required: false },
  { name: 'firm_branch_station', type: 'text', required: false },
  { name: 'branch_id', type: 'text', required: true },
  { name: 'branch_name', type: 'text', required: false },
  { name: 'prn', type: 'text', required: false },
  { name: 'borrower_name', type: 'text', required: true },
  { name: 'property_description', type: 'text', required: false },
  { name: 'loan_amount', type: 'number', required: false },
  { name: 'type_of_mortgage', type: 'text', required: false },
  { name: 'stamp_duty', type: 'number', required: false },
  { name: 'extra_copies', type: 'number', required: false },
  { name: 'registration_fee', type: 'number', required: false },
  { name: 'other_fees', type: 'number', required: false },
  { name: 'bank_charges', type: 'number', required: false },
  { name: 'transport', type: 'number', required: false },
  { name: 'total_disbursements', type: 'number', required: false },
  { name: 'legal_fees', type: 'number', required: false },
  { name: 'vat_18', type: 'number', required: false },
  { name: 'grand_total', type: 'number', required: false },
  { name: 'amount_paid', type: 'number', required: false },
  { name: 'due_balance', type: 'number', required: false },
  {
    name: 'file_lifecycle_status',
    type: 'select',
    required: false,
    maxSelect: 1,
    values: ['active', 'settled'],
  },
  { name: 'settled_date', type: 'text', required: false },
  { name: 'settlement_ref', type: 'text', required: false },
  { name: 'settled_by', type: 'text', required: false },
  {
    name: 'status_of_payment',
    type: 'select',
    required: false,
    maxSelect: 1,
    values: [...OPB_PAYMENT_STATUS_VALUES],
  },
  {
    name: 'prn_status',
    type: 'select',
    required: false,
    maxSelect: 1,
    values: [...SERVER_PRN_PAYMENT_STATUS_VALUES],
  },
  { name: 'date_of_payment', type: 'text', required: false },
  { name: 'date_of_return', type: 'text', required: false },
  { name: 'comments', type: 'text', required: false },
  { name: 'department', type: 'text', required: false },
  { name: 'assigned_lawyer_name', type: 'text', required: false },
  { name: 'assigned_lawyer_id', type: 'text', required: false },
  { name: 'metadata', type: 'json', required: false },
];

const OPB_PB_DEFAULT_RULES = {
  listRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || @request.auth.role = 'managing_partner' || @request.auth.id = 'qqojh8jpybxuvuc' || @request.auth.email = 'esthernahereza@mkadvocates.ug' || @request.auth.id = '1pgfmt4bfq9qefx' || @request.auth.email = 'barbaranyangoma@mkadvocates.ug' || @request.auth.id = '9851n7czfczppe5' || @request.auth.email = 'janetkemigisa@mkadvocates.ug' || @request.auth.id = '8xmhff37w5xk0bl' || @request.auth.email = 'charlesmuhumuza@mkadvocates.ug')",
  viewRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || @request.auth.role = 'managing_partner' || @request.auth.id = 'qqojh8jpybxuvuc' || @request.auth.email = 'esthernahereza@mkadvocates.ug' || @request.auth.id = '1pgfmt4bfq9qefx' || @request.auth.email = 'barbaranyangoma@mkadvocates.ug' || @request.auth.id = '9851n7czfczppe5' || @request.auth.email = 'janetkemigisa@mkadvocates.ug' || @request.auth.id = '8xmhff37w5xk0bl' || @request.auth.email = 'charlesmuhumuza@mkadvocates.ug')",
  createRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || @request.auth.id = 'qqojh8jpybxuvuc' || @request.auth.email = 'esthernahereza@mkadvocates.ug')",
  updateRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || @request.auth.id = 'qqojh8jpybxuvuc' || @request.auth.email = 'esthernahereza@mkadvocates.ug')",
  deleteRule:
    "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin' || @request.auth.id = 'qqojh8jpybxuvuc' || @request.auth.email = 'esthernahereza@mkadvocates.ug')",
};

const OPB_PB_DEFAULT_INDEXES = [
  `CREATE INDEX idx_${OPB_PB_COLLECTION}_prn ON ${OPB_PB_COLLECTION} (prn)`,
  `CREATE INDEX idx_${OPB_PB_COLLECTION}_branch_id ON ${OPB_PB_COLLECTION} (branch_id)`,
];

async function bootstrapOpbMortgagesCollection(
  suToken: string,
  options?: { timeoutMs?: number }
): Promise<{
  ok: boolean;
  created?: boolean;
  addedFields: string[];
  updatedRequiredFields: string[];
  rulesUpdated: boolean;
  error?: string;
}> {
  try {
    const timeoutMs = options?.timeoutMs;
    const existingRes = await pbRequest<any>(`/api/collections/${OPB_PB_COLLECTION}`, {
      method: 'GET',
      token: suToken,
      timeoutMs,
    });

    if (!existingRes.ok && existingRes.status === 404) {
      const createRes = await pbRequest<any>('/api/collections', {
        method: 'POST',
        token: suToken,
        timeoutMs,
        body: {
          name: OPB_PB_COLLECTION,
          type: 'base',
          ...OPB_PB_DEFAULT_RULES,
          fields: [
            ...OPB_PB_BOOTSTRAP_FIELDS,
            { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
            { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
          ],
          indexes: OPB_PB_DEFAULT_INDEXES,
        },
      });
      if (!createRes.ok) {
        return {
          ok: false,
          addedFields: [],
          updatedRequiredFields: [],
          rulesUpdated: false,
          error: formatServerPbError(createRes, 'Failed to create opb_mortgages collection.'),
        };
      }
      return {
        ok: true,
        created: true,
        addedFields: OPB_PB_BOOTSTRAP_FIELDS.map((f) => f.name),
        updatedRequiredFields: [],
        rulesUpdated: true,
      };
    }

    if (!existingRes.ok || !existingRes.data) {
      return {
        ok: false,
        addedFields: [],
        updatedRequiredFields: [],
        rulesUpdated: false,
        error: formatServerPbError(existingRes, 'Failed to inspect opb_mortgages collection.'),
      };
    }

    const col = existingRes.data;
    const usesV23Fields = Array.isArray(col.fields);
    const currentList: any[] = usesV23Fields
      ? col.fields.map((f: any) => ({ ...f }))
      : Array.isArray(col.schema)
        ? col.schema.map((f: any) => ({ ...f }))
        : [];
    const byName = new Map<string, any>();
    currentList.forEach((f: any) => {
      const nm = String(f?.name || '').trim();
      if (nm) byName.set(nm, f);
    });

    const addedFields: string[] = [];
    const updatedRequiredFields: string[] = [];

    for (const fieldDef of OPB_PB_BOOTSTRAP_FIELDS) {
      const existingField = byName.get(fieldDef.name);
      if (!existingField) {
        const nextField = usesV23Fields
          ? { ...fieldDef }
          : {
              name: fieldDef.name,
              type: fieldDef.type,
              required: Boolean(fieldDef.required),
              options:
                fieldDef.type === 'select'
                  ? { maxSelect: fieldDef.maxSelect ?? 1, values: fieldDef.values ?? [] }
                  : fieldDef.onlyInt
                    ? { noDecimal: true }
                    : {},
            };
        currentList.push(nextField);
        byName.set(fieldDef.name, nextField);
        addedFields.push(fieldDef.name);
      } else if (fieldDef.required && !existingField.required) {
        existingField.required = true;
        updatedRequiredFields.push(fieldDef.name);
      } else if (fieldDef.name === 'prn' && !fieldDef.required && existingField.required) {
        existingField.required = false;
        updatedRequiredFields.push(fieldDef.name);
      }
    }

    if (usesV23Fields) {
      const createdField = byName.get('created') || { name: 'created', type: 'autodate', onCreate: true, onUpdate: false };
      const updatedField = byName.get('updated') || { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true };
      const withoutAutodates = currentList.filter((f: any) => f?.name !== 'created' && f?.name !== 'updated');
      currentList.length = 0;
      currentList.push(...withoutAutodates, createdField, updatedField);
    }

    const patchBody: Record<string, any> = usesV23Fields
      ? { fields: currentList }
      : { schema: currentList };
    let rulesUpdated = false;
    (Object.keys(OPB_PB_DEFAULT_RULES) as Array<keyof typeof OPB_PB_DEFAULT_RULES>).forEach((rk) => {
      if (String(col[rk] ?? '') !== String(OPB_PB_DEFAULT_RULES[rk])) {
        patchBody[rk] = OPB_PB_DEFAULT_RULES[rk];
        rulesUpdated = true;
      }
    });

    const existingIndexes: string[] = Array.isArray(col.indexes) ? [...col.indexes] : [];
    let indexesUpdated = false;
    for (const idxSql of OPB_PB_DEFAULT_INDEXES) {
      const idxName = idxSql.match(/INDEX\s+(\S+)/i)?.[1] || '';
      if (idxName && !existingIndexes.some((s) => s.includes(idxName))) {
        existingIndexes.push(idxSql);
        indexesUpdated = true;
      }
    }
    if (indexesUpdated) {
      patchBody.indexes = existingIndexes;
    }

    if (addedFields.length === 0 && updatedRequiredFields.length === 0 && !rulesUpdated && !indexesUpdated) {
      return {
        ok: true,
        addedFields: [],
        updatedRequiredFields: [],
        rulesUpdated: false,
      };
    }

    const patchRes = await pbRequest<any>(`/api/collections/${encodeURIComponent(col.id || OPB_PB_COLLECTION)}`, {
      method: 'PATCH',
      token: suToken,
      body: patchBody,
      timeoutMs,
    });

    if (!patchRes.ok) {
      return {
        ok: false,
        addedFields: [],
        updatedRequiredFields: [],
        rulesUpdated: false,
        error: formatServerPbError(patchRes, 'Failed to bootstrap opb_mortgages schema.'),
      };
    }

    return {
      ok: true,
      addedFields,
      updatedRequiredFields,
      rulesUpdated,
    };
  } catch (err: any) {
    return {
      ok: false,
      addedFields: [],
      updatedRequiredFields: [],
      rulesUpdated: false,
      error: err?.message || 'Failed to sync opb_mortgages schema.',
    };
  }
}

function formatServerOpbPbError(
  res: { status: number; data: any; error?: string },
  fallback: string
): string {
  const rawLower = String(res?.data?.message || res?.error || '').trim().toLowerCase();
  if (
    rawLower.includes('missing collection context') ||
    rawLower.includes('missing or invalid collection context')
  ) {
    return 'Collection opb_mortgages has not been created in the central database yet. Saved to the firm register; create the opb_mortgages collection to enable cross-computer sync.';
  }
  if (res?.status === 403 && rawLower.includes('only superusers can perform this action')) {
    return 'Collection opb_mortgages API rules are currently restricted to Superusers only in the central database. Unlock the 5 API rules to @request.auth.id != "" to enable staff sync.';
  }
  return formatServerPbError(res, fallback);
}

const SERVER_OPB_LIST_FIELDS =
  'id,bank_name,record_year,month_sheet,date_of_instruction,date_of_receipt,bank_branch_station,firm_branch_station,branch_id,branch_name,prn,borrower_name,property_description,loan_amount,type_of_mortgage,stamp_duty,extra_copies,registration_fee,other_fees,bank_charges,transport,total_disbursements,legal_fees,vat_18,grand_total,amount_paid,due_balance,status_of_payment,file_lifecycle_status,settled_date,settlement_ref,settled_by,prn_status,date_of_payment,date_of_return,comments,department,assigned_lawyer_name,assigned_lawyer_id,created,updated';

let isOpbBgSyncInFlight = false;
let lastPbOpbWatermark = '';
let opbLifecycleSchemaEnsured = false;

async function syncServerOpbFromPb(
  bearerToken: string,
  force = false
): Promise<{ items: any[] | null; pbSynced: boolean }> {
  const verifiedActor = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
  const suToken = verifiedActor ? await getPbSuperuserToken() : null;
  const effectiveToken = bearerToken || suToken || '';
  if (!effectiveToken) return { items: null, pbSynced: false };

  if (force) {
    knownMissingPbCollections.delete(OPB_PB_COLLECTION);
  }

  let pbRes = await pbListCollectionWithMeta<any>(OPB_PB_COLLECTION, effectiveToken, {
    sort: '-created',
    fields: SERVER_OPB_LIST_FIELDS,
    perPage: '200',
  });
  if ((!pbRes.ok || pbRes.items.length === 0) && suToken && effectiveToken !== suToken) {
    if (force) {
      knownMissingPbCollections.delete(OPB_PB_COLLECTION);
    }
    const suRes = await pbListCollectionWithMeta<any>(OPB_PB_COLLECTION, suToken, {
      sort: '-created',
      fields: SERVER_OPB_LIST_FIELDS,
      perPage: '200',
    });
    if (suRes.ok) {
      pbRes = suRes;
    }
  }

  if (!pbRes.ok) {
    return { items: null, pbSynced: false };
  }

  lastPbOpbMortgagesSyncAt = Date.now();
  const latestDb = readDatabase();
  const existingById = new Map<string, any>();
  const existingList: any[] = Array.isArray((latestDb as any).opb_mortgages)
    ? (latestDb as any).opb_mortgages
    : [];
  existingList.forEach((item) => {
    if (item?.id) existingById.set(String(item.id), item);
  });

  const byId = new Map<string, any>();
  let latestUpdated = '';
  let latestId = '';
  pbRes.items.forEach((row) => {
    const upd = String(row?.updated || '');
    if (upd > latestUpdated) {
      latestUpdated = upd;
      latestId = String(row?.id || '');
    }
    const prev = existingById.get(String(row?.id || ''));
    const hasPbLifecycleColumn = row && Object.prototype.hasOwnProperty.call(row, 'file_lifecycle_status');
    const mergedRow =
      !hasPbLifecycleColumn && prev
        ? {
            ...row,
            file_lifecycle_status: prev.file_lifecycle_status,
            settled_date: prev.settled_date,
            settlement_ref: prev.settlement_ref,
            settled_by: prev.settled_by,
          }
        : row;
    const norm = normalizeServerOpbRecord(mergedRow);
    if (norm.id) byId.set(norm.id, norm);
  });
  const reconciled = Array.from(byId.values());
  lastPbOpbWatermark = `${reconciled.length}:${latestId}:${latestUpdated}`;

  // Reconcile strictly against PocketBase (pruning deleted IDs, including when 0 records remain)
  (latestDb as any).opb_mortgages = reconciled;
  writeDatabase(latestDb);
  return { items: reconciled, pbSynced: true };
}

app.get('/api/opb-mortgages', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({
        success: false,
        data: [],
        error: 'Authentication required to view Opportunity Bank mortgage records.',
      });
    }
    const accessCheck = await hasServerApprovedMortgageViewAccess(verified);
    if (!accessCheck.hasViewAccess) {
      return res.status(403).json({
        success: false,
        data: [],
        error: 'Access Restricted: View access is not yet authorized for your account.',
      });
    }
    const isBranchScopedViewer = Boolean(!verified.isSuperAdmin && !accessCheck.builtIn);
    if (isBranchScopedViewer && !doesServerGrantAllowBank(accessCheck, 'Opportunity Bank')) {
      return res.status(403).json({
        success: false,
        data: [],
        error: 'Access Restricted: Your account is not authorized to view Opportunity Bank records.',
      });
    }

    const bearerToken = verified.bearerToken;
    const forceSync = String(req.query.sync || '') === '1' || String(req.query.force || '') === '1';
    const includeMetadata = String(req.query.includeMetadata || '') === '1';
    let list: any[] = Array.isArray((db as any).opb_mortgages) ? (db as any).opb_mortgages : [];
    let pbSynced = false;

    // Reconcile directly against PocketBase `opb_mortgages` using lightweight watermark probe first
    const nowMs = Date.now();
    const isStale = nowMs - lastPbOpbMortgagesSyncAt > 5000;
    if (forceSync || list.length === 0 || isStale) {
      try {
        let shouldFullSync = forceSync || list.length === 0 || !lastPbOpbWatermark;
        if (!shouldFullSync) {
          const suToken = await getPbSuperuserToken();
          const probe = await pbProbeCollectionWatermark(OPB_PB_COLLECTION, bearerToken || suToken || '');
          if (probe.ok) {
            if (probe.watermark === lastPbOpbWatermark && probe.totalItems === list.length) {
              lastPbOpbMortgagesSyncAt = nowMs;
              pbSynced = true;
            } else {
              shouldFullSync = true;
            }
          } else {
            shouldFullSync = true;
          }
        }
        if (shouldFullSync) {
          const syncRes = await syncServerOpbFromPb(bearerToken, forceSync);
          if (syncRes.pbSynced && Array.isArray(syncRes.items)) {
            list = syncRes.items;
            pbSynced = true;
          } else if (forceSync) {
            list = [];
          }
        }
      } catch (syncErr) {
        console.warn('[GET /api/opb-mortgages] Sync notice:', syncErr);
        if (forceSync) {
          list = [];
        }
      }
    } else if (!isOpbBgSyncInFlight && nowMs - lastPbOpbMortgagesSyncAt > 2000) {
      isOpbBgSyncInFlight = true;
      void (async () => {
        const suToken = await getPbSuperuserToken();
        const probe = await pbProbeCollectionWatermark(OPB_PB_COLLECTION, bearerToken || suToken || '');
        if (!probe.ok || probe.watermark !== lastPbOpbWatermark) {
          await syncServerOpbFromPb(bearerToken, false);
        } else {
          lastPbOpbMortgagesSyncAt = Date.now();
        }
      })()
        .catch(() => null)
        .finally(() => {
          isOpbBgSyncInFlight = false;
        });
    }

    const { search } = req.query;
    const normalizedAll = list.map((item) => normalizeServerOpbRecord(item));
    const branchScopedAll = isBranchScopedViewer
      ? normalizedAll.filter((rec) =>
          doesServerRecordMatchBranch(rec, verified.branchId, verified.branchName)
        )
      : normalizedAll;
    const effectiveQuery = isBranchScopedViewer
      ? {
          ...(req.query as Record<string, any>),
          mkOffice: '',
          firmBranch: '',
          firm_branch_station: '',
        }
      : (req.query as Record<string, any>);
    const {
      filtered: periodFiltered,
      availableYears,
      availableMkOffices: rawAvailableMkOffices,
      availableBankBranches,
    } = filterServerMortgageRecordsByPeriod(
      branchScopedAll,
      effectiveQuery,
      Array.isArray((db as any).branches) ? (db as any).branches : [],
      isBranchScopedViewer ? [] : getPersistedServerBankBranches(db, 'opb')
    );
    const availableMkOffices = isBranchScopedViewer
      ? [verified.branchName]
      : rawAvailableMkOffices;
    let filtered = periodFiltered;

    if (search && String(search).trim()) {
      const q = String(search).trim().toLowerCase();
      filtered = filtered.filter((rec) =>
        [
          rec.prn,
          rec.borrower_name,
          rec.type_of_mortgage,
          rec.bank_branch_station,
          rec.firm_branch_station,
          rec.branch_name,
          rec.property_description,
          rec.status_of_payment,
          rec.prn_status || rec.PRN_Status || rec.payment_status_prn,
          rec.settlement_ref,
          rec.settled_by,
          rec.month_sheet,
          rec.record_year,
          rec.comments,
        ].some((v) => String(v || '').toLowerCase().includes(q))
      );
    }

    let activeCount = 0;
    let settledCount = 0;
    let activeTotalLoan = 0;
    let settledTotalLoan = 0;
    filtered.forEach((rec) => {
      const loan = Number(rec.loan_amount ?? rec.facility_amount ?? 0) || 0;
      if (normalizeMortgageLifecycleStatus(rec.file_lifecycle_status) === 'settled') {
        settledCount += 1;
        settledTotalLoan += loan;
      } else {
        activeCount += 1;
        activeTotalLoan += loan;
      }
    });

    const lifecycleFilter = req.query.lifecycle
      ? normalizeMortgageLifecycleFilter(req.query.lifecycle, 'all')
      : 'all';
    if (lifecycleFilter !== 'all') {
      filtered = filtered.filter((rec) => matchesMortgageLifecycleFilter(rec, lifecycleFilter));
    }

    filtered.sort((a: any, b: any) =>
      String(b.created_at || b.created || '').localeCompare(String(a.created_at || a.created || ''))
    );

    const totalLoan = filtered.reduce(
      (sum, rec) => sum + (Number(rec.loan_amount ?? rec.facility_amount ?? 0) || 0),
      0
    );

    const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
    if (hasPagination) {
      const safePage = Math.max(1, Math.floor(Number(req.query.page) || 1));
      const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(req.query.limit) || 25)));
      const from = (safePage - 1) * safeLimit;
      const paged = filtered
        .slice(from, from + safeLimit)
        .map((rec) => (includeMetadata ? rec : stripHeavyMortgageMetadata(rec)));
      return res.json({
        success: true,
        data: paged,
        total: filtered.length,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.max(1, Math.ceil(filtered.length / safeLimit)),
        pbSynced,
        summary: {
          totalCount: filtered.length,
          totalLoan,
          activeCount,
          settledCount,
          activeTotalLoan,
          settledTotalLoan,
          availableYears,
          availableMkOffices,
          availableBankBranches,
        },
        collection: OPB_PB_COLLECTION,
      });
    }

    res.json({
      success: true,
      data: includeMetadata ? filtered : filtered.map((rec) => stripHeavyMortgageMetadata(rec)),
      total: filtered.length,
      pbSynced,
      summary: {
        totalCount: filtered.length,
        totalLoan,
        activeCount,
        settledCount,
        activeTotalLoan,
        settledTotalLoan,
        availableYears,
        availableMkOffices,
        availableBankBranches,
      },
      collection: OPB_PB_COLLECTION,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/opb-mortgages/:id', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const accessCheck = await hasServerApprovedMortgageViewAccess(verified);
    if (!accessCheck.hasViewAccess) {
      return res.status(403).json({
        success: false,
        error: 'Access Restricted: View access is not yet authorized for your account.',
      });
    }
    const isBranchScopedViewer = Boolean(!verified.isSuperAdmin && !accessCheck.builtIn);
    if (isBranchScopedViewer && !doesServerGrantAllowBank(accessCheck, 'Opportunity Bank')) {
      return res.status(403).json({
        success: false,
        error: 'Access Restricted: Your account is not authorized to view Opportunity Bank records.',
      });
    }
    const recordId = String(req.params.id || '').trim();
    if (!recordId) {
      return res.status(400).json({ success: false, error: 'Missing mortgage record ID.' });
    }
    const suToken = await getPbSuperuserToken();
    const effectiveToken = verified.bearerToken || suToken || '';
    if (effectiveToken) {
      let pbRes = await pbRequest<any>(
        `/api/collections/${encodeURIComponent(OPB_PB_COLLECTION)}/records/${encodeURIComponent(recordId)}`,
        { token: effectiveToken }
      );
      if (!pbRes.ok && pbRes.status !== 404 && suToken && effectiveToken !== suToken) {
        pbRes = await pbRequest<any>(
          `/api/collections/${encodeURIComponent(OPB_PB_COLLECTION)}/records/${encodeURIComponent(recordId)}`,
          { token: suToken }
        );
      }
      if (pbRes.status === 404) {
        const latestDb = readDatabase();
        const prevList: any[] = Array.isArray((latestDb as any).opb_mortgages)
          ? (latestDb as any).opb_mortgages
          : [];
        (latestDb as any).opb_mortgages = prevList.filter((r) => String(r?.id) !== recordId);
        lastPbOpbWatermark = '';
        writeDatabase(latestDb);
        return res.status(404).json({ success: false, error: 'Mortgage record not found.' });
      }
      if (pbRes.ok && pbRes.data) {
        const norm = normalizeServerOpbRecord(pbRes.data);
        if (isBranchScopedViewer && !doesServerRecordMatchBranch(norm, verified.branchId, verified.branchName)) {
          return res.status(403).json({ success: false, error: 'Access Restricted to your assigned branch.' });
        }
        return res.json({ success: true, data: norm, collection: OPB_PB_COLLECTION });
      }
    }
    return res.status(404).json({ success: false, error: 'Mortgage record not found.' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/opb-mortgages', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    if (!verified.canMutateFtbOrOpb) {
      return res.status(403).json({
        success: false,
        error:
          'Permission Denied: Only Super Admin or Esther Jean is permitted to create Opportunity Bank mortgage records.',
      });
    }
    const bearerToken = verified.bearerToken;
    const payload = { ...(req.body || {}) };
    const alreadySavedToPb = Boolean(payload._clientCloudSaved) && isValidPbRecordIdServer(payload.id);
    delete payload._clientCloudSaved;

    const incomingBranchId = String(payload.branch_id || payload.branchId || '').trim();
    const incomingBranchName = String(
      payload.branch_name || payload.branchName || payload.firm_branch_station || ''
    ).trim();
    const targetBranch =
      incomingBranchId || incomingBranchName
        ? resolveCanonicalBranch(incomingBranchId, incomingBranchName)
        : resolveCanonicalBranch(verified.branchId, verified.branchName);

    const now = new Date().toISOString();
    const derivedOpbPostPeriod = deriveServerMortgagePeriod(
      payload.date_of_instruction ?? payload.date_of_instructions ?? payload.instruction_date,
      payload.date_of_receipt,
      payload.month_sheet,
      payload.record_year
    );
    const existingOpbBranches = getPersistedServerBankBranches(db, 'opb');
    const canonicalOpbBankBranch = canonicalizeServerBankBranch(
      payload.bank_branch_station,
      existingOpbBranches
    );
    let record = normalizeServerOpbRecord({
      ...payload,
      bank_branch_station: canonicalOpbBankBranch,
      id: payload.id || `opb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      bank_name: OPB_CANONICAL_BANK,
      client_bank_name: OPB_CANONICAL_BANK,
      branch_id: targetBranch.id,
      branch_name: incomingBranchName || targetBranch.name,
      firm_branch_station: incomingBranchName || targetBranch.name,
      month_sheet: derivedOpbPostPeriod.month_sheet,
      record_year: derivedOpbPostPeriod.record_year || new Date().getFullYear(),
      created_at: payload.created_at || now,
      updated_at: now,
    });

    if (!record.borrower_name) {
      return res.status(400).json({ success: false, error: 'Client / Borrower Name is required.' });
    }

    let cloudSaved = alreadySavedToPb;
    let cloudError: string | undefined;

    if (!alreadySavedToPb) {
      const suToken = await getPbSuperuserToken();
      const pbRes = await pbWriteOpbWithFieldPruning(
        'POST',
        `/api/collections/${OPB_PB_COLLECTION}/records`,
        bearerToken,
        suToken,
        buildServerOpbPbPayload(record)
      );
      if (pbRes.ok && pbRes.data?.id) {
        record = normalizeServerOpbRecord({ ...record, ...pbRes.data, id: String(pbRes.data.id) });
        cloudSaved = true;
      } else {
        cloudError = formatServerOpbPbError(pbRes, 'Failed to write Opportunity Bank record to opb_mortgages.');
      }
    }

    const currentList: any[] = Array.isArray((db as any).opb_mortgages) ? (db as any).opb_mortgages : [];
    const existingIdx = currentList.findIndex((item) => String(item.id) === String(record.id));
    if (existingIdx >= 0) {
      currentList[existingIdx] = { ...currentList[existingIdx], ...record };
    } else {
      currentList.unshift(record);
    }
    (db as any).opb_mortgages = currentList;
    if (record.bank_branch_station) {
      rememberServerBankBranches(db, 'opb', [record.bank_branch_station]);
    }
    writeDatabase(db);
    lastPbOpbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      data: record,
      cloudSaved,
      cloudError,
      collection: OPB_PB_COLLECTION,
      message: 'Opportunity Bank record saved successfully.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.put('/api/opb-mortgages/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const updates = { ...(req.body || {}) };
    const promotedClientId = isValidPbRecordIdServer(updates.id) ? String(updates.id) : id;
    const alreadySavedToPb = Boolean(updates._clientCloudSaved) && isValidPbRecordIdServer(promotedClientId);
    delete updates._clientCloudSaved;

    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    if (!verified.canMutateFtbOrOpb) {
      return res.status(403).json({
        success: false,
        error:
          'View-only access: Only Super Admin or Esther Jean is permitted to edit Opportunity Bank mortgage records.',
      });
    }
    const bearerToken = verified.bearerToken;
    const currentList: any[] = Array.isArray((db as any).opb_mortgages) ? (db as any).opb_mortgages : [];
    const index = currentList.findIndex(
      (m) => String(m.id) === String(id) || String(m.id) === String(promotedClientId)
    );
    if (index === -1) {
      return res.status(404).json({ success: false, error: 'Opportunity Bank record not found.' });
    }

    const existing = currentList[index];
    const incomingBranchId = String(updates.branch_id || updates.branchId || '').trim();
    const incomingBranchName = String(
      updates.branch_name || updates.branchName || updates.firm_branch_station || ''
    ).trim();
    if (incomingBranchId || incomingBranchName) {
      const targetBranch = resolveCanonicalBranch(incomingBranchId, incomingBranchName);
      updates.branch_id = targetBranch.id;
      updates.branch_name = incomingBranchName || targetBranch.name;
      updates.firm_branch_station = incomingBranchName || targetBranch.name;
    }

    const prevOpbPrn = normalizeServerOpbPrnString(existing?.prn ?? '');
    if ('prn' in updates) {
      updates.prn = normalizeServerOpbPrnString(updates.prn);
    }
    const effectiveOpbPrn = 'prn' in updates ? updates.prn : prevOpbPrn;
    if ('prn_status' in updates || 'prn' in updates) {
      const prnJustAdded = !prevOpbPrn && Boolean(effectiveOpbPrn);
      const explicitStatus =
        'prn_status' in updates
          ? updates.prn_status
          : prnJustAdded
            ? ''
            : existing?.prn_status || existing?.PRN_Status || existing?.payment_status_prn;
      const resolvedStatus = resolveServerEffectivePrnStatus(effectiveOpbPrn, explicitStatus);
      updates.prn_status = resolvedStatus;
      updates.payment_status_prn = resolvedStatus;
      updates.PRN_Status = resolvedStatus;
    }
    if ('bank_branch_station' in updates) {
      updates.bank_branch_station = canonicalizeServerBankBranch(
        updates.bank_branch_station,
        getPersistedServerBankBranches(db, 'opb')
      );
    }
    if ('comments' in updates) {
      const nextComments = String(updates.comments ?? '').trim();
      updates.comments = nextComments;
      updates.remarks = nextComments;
      updates.comments_remarks = nextComments;
      updates.notes = nextComments;
      const existingMeta = parseServerOpbMeta(existing?.metadata);
      updates.metadata = {
        ...existingMeta,
        ...parseServerOpbMeta(updates.metadata),
        comments: nextComments,
        remarks: nextComments,
        comments_remarks: nextComments,
        notes: nextComments,
      };
      if (existing?.bank_specific_data) {
        const existingBsd = parseServerOpbMeta(existing.bank_specific_data);
        updates.bank_specific_data = {
          ...existingBsd,
          comments: nextComments,
          remarks: nextComments,
          notes: nextComments,
        };
      }
    }
    // Keep settlement lifecycle strictly decoupled from normal record/payment edits
    delete updates.file_lifecycle_status;
    delete updates.settled_date;
    delete updates.settlement_ref;
    delete updates.settled_by;
    const incomingOpbMeta = { ...parseServerOpbMeta(updates.metadata) };
    delete incomingOpbMeta.file_lifecycle_status;
    delete incomingOpbMeta.settled_date;
    delete incomingOpbMeta.settlement_ref;
    delete incomingOpbMeta.settled_by;
    delete incomingOpbMeta.lifecycle_history;

    const mergedOpbMeta = {
      ...parseServerOpbMeta(existing?.metadata),
      ...incomingOpbMeta,
    };
    const updatedMerged = normalizeServerOpbRecord({
      ...existing,
      ...updates,
      metadata: mergedOpbMeta,
      id: isValidPbRecordIdServer(promotedClientId) ? promotedClientId : id,
      bank_name: OPB_CANONICAL_BANK,
      client_bank_name: OPB_CANONICAL_BANK,
      updated_at: new Date().toISOString(),
    });
    if (!updatedMerged.borrower_name) {
      return res.status(400).json({ success: false, error: 'Client / Borrower Name is required.' });
    }
    currentList[index] = updatedMerged;

    let cloudSaved = alreadySavedToPb;
    let cloudError: string | undefined;
    if (!alreadySavedToPb) {
      const suToken = await getPbSuperuserToken();
      const pbIsExistingRecord = isValidPbRecordIdServer(promotedClientId);
      const pbRes = await pbWriteOpbWithFieldPruning(
        pbIsExistingRecord ? 'PATCH' : 'POST',
        pbIsExistingRecord
          ? `/api/collections/${OPB_PB_COLLECTION}/records/${encodeURIComponent(promotedClientId)}`
          : `/api/collections/${OPB_PB_COLLECTION}/records`,
        bearerToken,
        suToken,
        buildServerOpbPbPayload(updatedMerged)
      );
      if (pbRes.ok && pbRes.data?.id) {
        cloudSaved = true;
        currentList[index] = normalizeServerOpbRecord({
          ...updatedMerged,
          ...pbRes.data,
          id: String(pbRes.data.id),
        });
      } else if (!pbRes.ok) {
        cloudError = formatServerOpbPbError(pbRes, 'Failed to sync Opportunity Bank record to opb_mortgages.');
      }
    }

    (db as any).opb_mortgages = currentList;
    if (currentList[index]?.bank_branch_station) {
      rememberServerBankBranches(db, 'opb', [currentList[index].bank_branch_station]);
    }
    writeDatabase(db);
    lastPbOpbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      data: currentList[index],
      cloudSaved,
      cloudError,
      collection: OPB_PB_COLLECTION,
      message: 'Opportunity Bank record updated successfully.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/opb-mortgages/:id/lifecycle', async (req: Request, res: Response) => {
  try {
    const recordId = String(req.params.id || '').trim();
    if (!recordId) {
      return res.status(400).json({ success: false, error: 'Missing mortgage record ID.' });
    }
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }

    const rawAction = String(req.body?.action || '').trim().toLowerCase();
    if (rawAction !== 'settle' && rawAction !== 'reopen') {
      return res.status(400).json({
        success: false,
        error: 'Invalid lifecycle action. Expected "settle" or "reopen".',
      });
    }
    if (rawAction === 'settle' && !verified.canMarkMortgageSettled) {
      return res.status(403).json({
        success: false,
        error:
          'Permission Denied: You are not authorized to mark Opportunity Bank mortgage files as Settled.',
      });
    }
    if (rawAction === 'reopen' && !verified.canReopenSettledMortgage) {
      return res.status(403).json({
        success: false,
        error:
          'Permission Denied: Only Approvers, Managing Partner, or Super Admin can reopen a Settled mortgage file.',
      });
    }

    const suToken = await getPbSuperuserToken();
    const effectiveToken = verified.bearerToken || suToken || '';
    if (suToken && !opbLifecycleSchemaEnsured) {
      opbLifecycleSchemaEnsured = true;
      await bootstrapOpbMortgagesCollection(suToken).catch(() => null);
    }

    // Fetch latest authoritative record (with full metadata/payment_history) from PocketBase first
    let baseRecord: Record<string, any> | null = null;
    if (effectiveToken && isValidPbRecordIdServer(recordId)) {
      let pbFetch = await pbRequest<any>(
        `/api/collections/${encodeURIComponent(OPB_PB_COLLECTION)}/records/${encodeURIComponent(recordId)}`,
        { token: effectiveToken }
      );
      if (!pbFetch.ok && pbFetch.status !== 404 && suToken && effectiveToken !== suToken) {
        pbFetch = await pbRequest<any>(
          `/api/collections/${encodeURIComponent(OPB_PB_COLLECTION)}/records/${encodeURIComponent(recordId)}`,
          { token: suToken }
        );
      }
      if (pbFetch.status === 404) {
        return res.status(404).json({ success: false, error: 'Opportunity Bank mortgage record not found.' });
      }
      if (pbFetch.ok && pbFetch.data) {
        baseRecord = normalizeServerOpbRecord(pbFetch.data);
      }
    }

    const currentList: any[] = Array.isArray((db as any).opb_mortgages) ? (db as any).opb_mortgages : [];
    const existingIdx = currentList.findIndex((m) => String(m?.id) === recordId);
    if (!baseRecord && existingIdx >= 0) {
      baseRecord = normalizeServerOpbRecord(currentList[existingIdx]);
    }
    if (!baseRecord) {
      return res.status(404).json({ success: false, error: 'Opportunity Bank mortgage record not found.' });
    }

    const sanitized = sanitizeSettlementPayload(req.body || {});
    const nowIso = new Date().toISOString();
    const actorLabel = verified.name || verified.email || 'Authorized Staff';
    const prevLifecycle = extractMortgageLifecycleState(baseRecord);
    const nextStatus: MortgageFileLifecycleStatus = rawAction === 'settle' ? 'settled' : 'active';

    const newEvent: MortgageLifecycleEvent = {
      id: createLifecycleEventId(),
      action: rawAction,
      from_status: prevLifecycle.file_lifecycle_status,
      to_status: nextStatus,
      date: rawAction === 'settle' ? sanitized.settled_date : nowIso.slice(0, 10),
      settlement_ref: rawAction === 'settle' ? sanitized.settlement_ref : prevLifecycle.settlement_ref || '',
      actor_name: actorLabel,
      actor_email: verified.email || '',
      actor_role: verified.roleTitle || verified.role || '',
      reason: sanitized.reason || undefined,
      due_balance_at_action: computeDueBalance(baseRecord.grand_total, baseRecord.amount_paid),
      recorded_at: nowIso,
    };

    const nextHistory = [...prevLifecycle.lifecycle_history, newEvent];
    const existingMeta = parseServerOpbMeta(baseRecord.metadata);
    let updatedRecord = normalizeServerOpbRecord({
      ...baseRecord,
      file_lifecycle_status: nextStatus,
      settled_date: rawAction === 'settle' ? sanitized.settled_date : '',
      settlement_ref: rawAction === 'settle' ? sanitized.settlement_ref : '',
      settled_by: rawAction === 'settle' ? actorLabel : '',
      metadata: {
        ...existingMeta,
        file_lifecycle_status: nextStatus,
        settled_date: rawAction === 'settle' ? sanitized.settled_date : '',
        settlement_ref: rawAction === 'settle' ? sanitized.settlement_ref : '',
        settled_by: rawAction === 'settle' ? actorLabel : '',
        lifecycle_history: nextHistory,
      },
      updated_at: nowIso,
    });

    let cloudSaved = false;
    let cloudError: string | undefined;
    if (isValidPbRecordIdServer(recordId)) {
      const pbRes = await pbWriteOpbWithFieldPruning(
        'PATCH',
        `/api/collections/${OPB_PB_COLLECTION}/records/${encodeURIComponent(recordId)}`,
        verified.bearerToken,
        suToken,
        buildServerOpbPbPayload(updatedRecord)
      );
      if (pbRes.ok) {
        cloudSaved = true;
        if (pbRes.data?.id) {
          updatedRecord = normalizeServerOpbRecord({
            ...updatedRecord,
            ...pbRes.data,
            file_lifecycle_status: nextStatus,
            settled_date: updatedRecord.settled_date,
            settlement_ref: updatedRecord.settlement_ref,
            settled_by: updatedRecord.settled_by,
            metadata: {
              ...parseServerOpbMeta(pbRes.data?.metadata),
              ...updatedRecord.metadata,
            },
            id: String(pbRes.data.id),
          });
        }
      } else {
        cloudError = formatServerOpbPbError(
          pbRes,
          'Failed to sync Opportunity Bank settlement status to opb_mortgages.'
        );
      }
    }

    if (existingIdx >= 0) {
      currentList[existingIdx] = updatedRecord;
    } else {
      currentList.unshift(updatedRecord);
    }
    (db as any).opb_mortgages = currentList;
    const auditLogs: any[] = Array.isArray((db as any).audit_logs) ? (db as any).audit_logs : [];
    auditLogs.unshift({
      id: createLifecycleEventId(),
      collection: OPB_PB_COLLECTION,
      record_id: updatedRecord.id,
      borrower_name: updatedRecord.borrower_name,
      prn: updatedRecord.prn,
      action: rawAction === 'settle' ? 'OPB_MORTGAGE_MARKED_SETTLED' : 'OPB_MORTGAGE_REOPENED_ACTIVE',
      performed_by: actorLabel,
      user_id: verified.id || null,
      user_email: verified.email || null,
      user_role: verified.roleTitle || verified.role,
      branch: updatedRecord.firm_branch_station || verified.branchName,
      changes: newEvent,
      created_at: nowIso,
    });
    (db as any).audit_logs = auditLogs.slice(0, 2000);
    writeDatabase(db);
    lastPbOpbMortgagesSyncAt = Date.now();
    lastPbOpbWatermark = '';

    if (effectiveToken && !knownMissingPbCollections.has('audit_logs')) {
      const auditRes = await pbRequest('/api/collections/audit_logs/records', {
        method: 'POST',
        token: effectiveToken,
        body: {
          case_id: null,
          case_number: updatedRecord.prn || updatedRecord.id,
          action: rawAction === 'settle' ? 'OPB_MORTGAGE_MARKED_SETTLED' : 'OPB_MORTGAGE_REOPENED_ACTIVE',
          performed_by: actorLabel,
          user_id: verified.id || null,
          user_email: verified.email || null,
          user_role: verified.roleTitle || verified.role,
          branch: updatedRecord.firm_branch_station || verified.branchName,
          changes: newEvent,
        },
      }).catch(() => null);
      if (
        auditRes &&
        (auditRes.status === 404 ||
          String(auditRes.error || '').toLowerCase().includes('missing collection context'))
      ) {
        knownMissingPbCollections.add('audit_logs');
      }
    }

    return res.json({
      success: true,
      data: updatedRecord,
      cloudSaved,
      cloudError,
      event: newEvent,
      collection: OPB_PB_COLLECTION,
      message:
        rawAction === 'settle'
          ? 'Opportunity Bank mortgage file marked as Settled.'
          : 'Opportunity Bank mortgage file reopened to Active.',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Unable to update lifecycle status.' });
  }
});

app.delete('/api/opb-mortgages/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    if (!verified.canMutateFtbOrOpb) {
      return res.status(403).json({
        success: false,
        error:
          'View-only access: Only Super Admin or Esther Jean is permitted to delete Opportunity Bank mortgage records.',
      });
    }
    const bearerToken = verified.bearerToken;
    const currentList: any[] = Array.isArray((db as any).opb_mortgages) ? (db as any).opb_mortgages : [];

    if (isValidPbRecordIdServer(id)) {
      const suToken = await getPbSuperuserToken();
      const delToken = bearerToken || suToken || '';
      if (delToken) {
        const delRes = await pbRequest(
          `/api/collections/${OPB_PB_COLLECTION}/records/${encodeURIComponent(id)}`,
          { method: 'DELETE', token: delToken }
        );
        if (
          !delRes.ok &&
          suToken &&
          delToken !== suToken &&
          (delRes.status === 401 || delRes.status === 403 || delRes.status === 404)
        ) {
          await pbRequest(
            `/api/collections/${OPB_PB_COLLECTION}/records/${encodeURIComponent(id)}`,
            { method: 'DELETE', token: suToken }
          );
        }
      }
    }

    (db as any).opb_mortgages = currentList.filter((m) => String(m.id) !== String(id));
    writeDatabase(db);
    lastPbOpbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      collection: OPB_PB_COLLECTION,
      message: 'Opportunity Bank record deleted successfully.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/opb-mortgages/batch', async (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const verified = await resolveVerifiedServerActor(req, db);
    if (!verified) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    if (!verified.canMutateFtbOrOpb) {
      return res.status(403).json({
        success: false,
        error:
          'Forbidden: Only Super Admin or Esther Jean is permitted to import Opportunity Bank mortgage records.',
      });
    }
    const actor = verified;
    const bearerToken = verified.bearerToken;
    const verifiedPbImporter = verified.pbUser;

    const { records } = req.body;
    if (!Array.isArray(records) || records.length === 0) {
      return res.status(400).json({ success: false, error: 'Records array is required.' });
    }

    const currentOpb: any[] = Array.isArray((db as any).opb_mortgages) ? (db as any).opb_mortgages : [];
    const suToken = verifiedPbImporter ? await getPbSuperuserToken() : null;
    const now = new Date().toISOString();

    const normalizedIncoming: any[] = [];
    let pbSavedCount = 0;
    let pbFailedCount = 0;
    const pbErrors: Array<{ rowIndex: number; clientName: string; error: string }> = [];

    const expandedIncoming: any[] = [];
    for (let idx = 0; idx < records.length; idx += 1) {
      const r = records[idx] || {};
      const rowIndex = Number(r._rowIndex || idx + 1);
      const rawPrnVal = r.prn ?? r.PRN ?? r.mortgage_no ?? r.rim_no ?? '';
      const shouldSplit = r._splitSlashPrns !== false && !r._alreadySplitPrn;
      const prnParts = shouldSplit ? splitServerOpbPrns(rawPrnVal) : [];
      if (shouldSplit && prnParts.length > 1) {
        prnParts.forEach((singlePrn) => {
          expandedIncoming.push({
            ...r,
            prn: singlePrn,
            _rowIndex: rowIndex,
          });
        });
      } else {
        expandedIncoming.push({
          ...r,
          prn: normalizeServerOpbPrnString(rawPrnVal),
          _rowIndex: rowIndex,
        });
      }
    }

    const knownOpbBranches = getPersistedServerBankBranches(db, 'opb');
    for (let idx = 0; idx < expandedIncoming.length; idx += 1) {
      const {
        _clientCloudSaved,
        _importAction,
        _filledFields,
        _rowIndex,
        _alreadySplitPrn,
        _splitSlashPrns,
        _splitPart,
        _splitTotal,
        _sourceRowNumber,
        _originalPrn,
        ...cleanSource
      } = expandedIncoming[idx] || {};
      const rowIndex = Number(_rowIndex || idx + 1);
      const alreadySavedToPb = Boolean(_clientCloudSaved) && isValidPbRecordIdServer(cleanSource.id);
      const isUpdateAction = _importAction === 'update' && isValidPbRecordIdServer(cleanSource.id);

      const branchMeta = resolveCanonicalBranch(
        cleanSource.branch_id || cleanSource.branchId || actor.branchId,
        cleanSource.branch_name || cleanSource.branchName || cleanSource.firm_branch_station || actor.branchName
      );
      const resolvedPrn = normalizeServerOpbPrnString(
        cleanSource.prn ?? cleanSource.PRN ?? cleanSource.mortgage_no ?? cleanSource.rim_no ?? ''
      );
      const resolvedBorrower = String(cleanSource.borrower_name ?? cleanSource.client_name ?? '').trim();
      const resolvedBranchName = String(
        cleanSource.branch_name || cleanSource.firm_branch_station || branchMeta.name
      ).trim();
      const canonicalBatchOpbBranch = canonicalizeServerBankBranch(
        cleanSource.bank_branch_station,
        knownOpbBranches
      );
      if (
        canonicalBatchOpbBranch &&
        !knownOpbBranches.some((b) => b.toLowerCase() === canonicalBatchOpbBranch.toLowerCase())
      ) {
        knownOpbBranches.push(canonicalBatchOpbBranch);
      }

      if (!resolvedBorrower) {
        pbFailedCount += 1;
        pbErrors.push({
          rowIndex,
          clientName: `Row ${rowIndex}`,
          error: 'Borrower Name is required.',
        });
        continue;
      }

      const resolvedDateInstruction = String(
        cleanSource.date_of_instruction ??
          cleanSource.date_of_instructions ??
          cleanSource.instruction_date ??
          cleanSource.date_of_receipt ??
          ''
      ).trim();
      const derivedOpbBatchPeriod = deriveServerMortgagePeriod(
        resolvedDateInstruction,
        cleanSource.date_of_receipt,
        cleanSource.month_sheet,
        cleanSource.record_year
      );

      let rec = normalizeServerOpbRecord({
        ...cleanSource,
        bank_branch_station: canonicalBatchOpbBranch,
        id: cleanSource.id || `opb-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
        bank_name: OPB_CANONICAL_BANK,
        client_bank_name: OPB_CANONICAL_BANK,
        prn: resolvedPrn,
        borrower_name: resolvedBorrower,
        date_of_instruction: resolvedDateInstruction,
        date_of_receipt: String(cleanSource.date_of_receipt ?? resolvedDateInstruction).trim(),
        branch_id: branchMeta.id,
        branch_name: resolvedBranchName,
        firm_branch_station: String(cleanSource.firm_branch_station || resolvedBranchName).trim(),
        month_sheet: derivedOpbBatchPeriod.month_sheet,
        record_year: derivedOpbBatchPeriod.record_year || new Date().getFullYear(),
        created_at: cleanSource.created_at || now,
        updated_at: now,
      });

      if (alreadySavedToPb) {
        pbSavedCount += 1;
      } else {
        const pbRes = isUpdateAction
          ? await pbWriteOpbWithFieldPruning(
              'PATCH',
              `/api/collections/${OPB_PB_COLLECTION}/records/${encodeURIComponent(rec.id)}`,
              bearerToken,
              suToken,
              buildServerOpbPbPayload(rec)
            )
          : await pbWriteOpbWithFieldPruning(
              'POST',
              `/api/collections/${OPB_PB_COLLECTION}/records`,
              bearerToken,
              suToken,
              buildServerOpbPbPayload(rec)
            );
        if (pbRes.ok && pbRes.data?.id) {
          pbSavedCount += 1;
          rec = normalizeServerOpbRecord({ ...rec, ...pbRes.data, id: String(pbRes.data.id) });
        } else {
          pbFailedCount += 1;
          pbErrors.push({
            rowIndex,
            clientName: resolvedBorrower || `Row ${rowIndex}`,
            error: formatServerOpbPbError(pbRes, 'Failed to write Opportunity Bank record to opb_mortgages.'),
          });
        }
      }

      normalizedIncoming.push(rec);
    }

    const merged = [...currentOpb];
    const idIndexMap = new Map<string, number>();
    merged.forEach((item, i) => {
      if (item?.id) idIndexMap.set(String(item.id), i);
    });
    const newItems: any[] = [];
    normalizedIncoming.forEach((item) => {
      const key = String(item.id);
      const existingIdx = idIndexMap.get(key);
      if (existingIdx !== undefined) {
        merged[existingIdx] = { ...merged[existingIdx], ...item };
      } else {
        newItems.push(item);
      }
    });

    (db as any).opb_mortgages = [...newItems, ...merged];
    rememberServerBankBranches(
      db,
      'opb',
      normalizedIncoming.map((item) => item?.bank_branch_station)
    );
    writeDatabase(db);
    lastPbOpbMortgagesSyncAt = Date.now();

    res.json({
      success: true,
      collection: OPB_PB_COLLECTION,
      count: normalizedIncoming.length,
      pbSavedCount,
      pbFailedCount,
      pbErrors: pbErrors.slice(0, 25),
      cloudSaved: pbFailedCount === 0 && pbSavedCount > 0,
      records: normalizedIncoming,
      message:
        pbFailedCount === 0
          ? `Successfully synced ${pbSavedCount} Opportunity Bank records to opb_mortgages.`
          : `Synced ${pbSavedCount} of ${normalizedIncoming.length} Opportunity Bank records (${pbFailedCount} failed).`,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/opb-mortgages/bootstrap', async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedUser = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
    if (!verifiedUser) {
      return res.status(401).json({ success: false, error: 'Valid authenticated session required.' });
    }
    const roleMeta = resolveCanonicalRole(
      verifiedUser.role_id || verifiedUser.role,
      verifiedUser.role_title,
      verifiedUser.is_super_admin,
      verifiedUser.email
    );
    if (!roleMeta.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Only a Super Admin can bootstrap the opb_mortgages collection.',
      });
    }
    const suToken = await getPbSuperuserToken();
    if (!suToken) {
      return res.status(412).json({
        success: false,
        error:
          'Server environment variables POCKETBASE_ADMIN_EMAIL and POCKETBASE_ADMIN_PASSWORD are not configured.',
      });
    }
    const result = await bootstrapOpbMortgagesCollection(suToken);
    if (!result.ok) {
      return res.status(502).json({ success: false, ...result });
    }
    return res.json({ success: true, collection: OPB_PB_COLLECTION, ...result });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to bootstrap opb_mortgages.' });
  }
});

// ==============================================================================
// User Update API Route: Syncs BOTH Supabase Auth user_metadata AND public profiles table
// ==============================================================================
// Helper to resolve canonical branch station (preserves custom branches too)
function resolveCanonicalBranch(branchId?: string, branchName?: string) {
  const bId = (branchId || '').trim();
  const bName = (branchName || '').trim();
  const clean = `${bId} ${bName}`.toLowerCase();

  if (bId === 'ftp-reg' || clean.includes('fort') || clean.includes('portal') || clean.includes('ftp')) {
    return { id: 'ftp-reg', name: 'Fort Portal Regional Office' };
  }
  if (bId === 'mbr-reg' || clean.includes('mbarara') || clean.includes('mbr')) {
    return { id: 'mbr-reg', name: 'Mbarara Regional Office' };
  }
  if (bId === 'msk-reg' || clean.includes('masaka') || clean.includes('msk')) {
    return { id: 'msk-reg', name: 'Masaka Regional Office' };
  }
  if (bId === 'jnj-reg' || clean.includes('jinja') || clean.includes('jnj')) {
    return { id: 'jnj-reg', name: 'Jinja Regional Office' };
  }
  if (bId === 'glu-reg' || clean.includes('gulu') || clean.includes('glu')) {
    return { id: 'glu-reg', name: 'Gulu Regional Office' };
  }
  if (bId === 'msn-reg' || clean.includes('masindi') || clean.includes('msn')) {
    return { id: 'msn-reg', name: 'Masindi Regional Office' };
  }
  if (bId === 'kla-hq' || clean.includes('kampala') || clean.includes('head office') || clean.includes('kla')) {
    return { id: 'kla-hq', name: 'Kampala Central (Head Office)' };
  }
  // Support custom dynamically added branches
  if (bId && (bId.startsWith('br-') || bName)) {
    return { id: bId, name: bName || bId };
  }
  return { id: 'kla-hq', name: 'Kampala Central (Head Office)' };
}

// Helper to resolve canonical role and privileges
function resolveCanonicalRole(roleId?: string, roleTitle?: string, isSuper?: boolean, email?: string) {
  const rawId = sanitizeRoleValueServer(roleId);
  const lowerId = rawId.toLowerCase();
  const cleanTitle = sanitizeRoleValueServer(roleTitle);
  const clean = `${lowerId} ${cleanTitle.toLowerCase()}`;
  const cleanEmail = (email || '').trim().toLowerCase();

  const lowerTitle = cleanTitle.toLowerCase();
  const isFallbackId =
    !lowerId ||
    lowerId === 'lawyer' ||
    lowerId === 'staff' ||
    lowerId === 'user' ||
    lowerId === 'employee' ||
    lowerId === 'branch_staff' ||
    lowerId === 'firm_staff';

  if (
    cleanEmail !== 'infosightug@gmail.com' &&
    (cleanEmail === 'charlesmuhumuza@mkadvocates.ug' ||
      lowerId === 'role-managing-partner' ||
      lowerId === 'managing_partner' ||
      lowerId === 'managing-partner' ||
      lowerTitle === 'managing partner')
  ) {
    return {
      roleId: 'role-managing-partner',
      role: 'managing_partner',
      roleTitle: cleanTitle && !lowerTitle.includes('super admin') ? cleanTitle : 'Managing Partner',
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }

  if (
    cleanEmail === 'infosightug@gmail.com' ||
    lowerId === 'role-super-admin' ||
    lowerId === 'super_admin' ||
    lowerId === 'superadmin' ||
    lowerId === 'system_admin' ||
    (isFallbackId && (lowerTitle === 'super admin (it coordinator)' || lowerTitle === 'super admin' || lowerTitle === 'it coordinator')) ||
    (isSuper === true && lowerId !== 'role-partner' && lowerId !== 'partner')
  ) {
    return {
      roleId: 'role-super-admin',
      role: 'super_admin',
      roleTitle: cleanTitle || 'Super Admin (IT Coordinator)',
      isSuperAdmin: true,
      isBranchAdmin: false,
    };
  }

  if (
    lowerId === 'role-partner' ||
    lowerId === 'partner' ||
    (isFallbackId && (lowerTitle === 'partner' || lowerTitle === 'firm partner' || lowerTitle === 'senior partner'))
  ) {
    return {
      roleId: 'role-partner',
      role: 'partner',
      roleTitle: cleanTitle || 'Partner',
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }

  if (
    lowerId === 'role-finance-assistant' ||
    lowerId === 'finance_assistant' ||
    lowerId === 'finance-assistant' ||
    lowerTitle === 'finance assistant' ||
    (!lowerTitle.includes('admin') && lowerTitle.includes('finance') && lowerTitle.includes('assistant'))
  ) {
    return {
      roleId: 'role-finance-assistant',
      role: 'finance_assistant',
      roleTitle: cleanTitle || 'Finance Assistant',
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }

  if (
    lowerId === 'role-administration-finance' ||
    lowerId === 'role-finance-admin' ||
    lowerId === 'role_finance_admin' ||
    lowerId === 'administration_finance' ||
    lowerId === 'administration-finance' ||
    lowerId === 'finance_admin' ||
    lowerId === 'finance-admin' ||
    lowerId === 'finance_administration' ||
    lowerId === 'finance-administration' ||
    clean === 'finance_admin' ||
    clean === 'finance-admin' ||
    clean === 'finance_administration' ||
    clean === 'finance-administration' ||
    clean.includes('administration & finance') ||
    clean.includes('administration and finance') ||
    clean.includes('finance & administration') ||
    clean.includes('finance and administration') ||
    lowerTitle === 'administration & finance' ||
    lowerTitle === 'administration and finance' ||
    lowerTitle === 'finance & administration' ||
    lowerTitle === 'finance and administration' ||
    lowerTitle === 'firm-wide finance & administration' ||
    lowerTitle === 'firm-wide administration & finance' ||
    lowerTitle === 'finance_admin' ||
    lowerTitle === 'finance-admin' ||
    lowerTitle === 'finance_administration' ||
    lowerTitle === 'finance-administration' ||
    (lowerTitle.includes('finance') && lowerTitle.includes('administration') && !lowerTitle.includes('assistant'))
  ) {
    const isRawFinanceKey = [
      'finance_admin',
      'finance-admin',
      'finance_administration',
      'finance-administration',
      'administration_finance',
      'administration-finance',
      'role-administration-finance',
    ].includes(lowerTitle);
    return {
      roleId: 'role-administration-finance',
      role: 'administration_finance',
      roleTitle: cleanTitle && !isRawFinanceKey ? cleanTitle : 'Administration & Finance',
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }

  if (
    lowerId === 'role-admin-finance-assistant' ||
    lowerId === 'admin_finance_assistant' ||
    lowerId === 'admin-finance-assistant' ||
    clean.includes('admin & finance assistant') ||
    clean.includes('admin and finance assistant') ||
    (lowerTitle.includes('admin') && lowerTitle.includes('finance') && lowerTitle.includes('assistant'))
  ) {
    return {
      roleId: 'role-admin-finance-assistant',
      role: 'admin_finance_assistant',
      roleTitle: cleanTitle || 'Admin & Finance Assistant',
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }
  if (
    lowerId === 'role-admin' ||
    lowerId === 'admin' ||
    lowerId === 'branch_admin' ||
    lowerId === 'branch-admin' ||
    lowerId === 'office_admin' ||
    clean.includes('branch admin') ||
    (isFallbackId && (lowerTitle === 'branch administrator' || lowerTitle === 'office administrator' || lowerTitle === 'office admin'))
  ) {
    return {
      roleId: 'role-admin',
      role: 'branch_admin',
      roleTitle: cleanTitle || 'Branch Administrator',
      isSuperAdmin: false,
      isBranchAdmin: true,
    };
  }
  if (
    lowerId === 'role-team-lead' ||
    lowerId === 'role-lead' ||
    lowerId === 'team_lead' ||
    lowerId === 'lead' ||
    lowerId === 'litigation_lead' ||
    (isFallbackId && (lowerTitle === 'regional team lead' || lowerTitle === 'team lead' || lowerTitle === 'litigation lead'))
  ) {
    return {
      roleId: 'role-team-lead',
      role: 'team_lead',
      roleTitle: cleanTitle || 'Regional Team Lead',
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }
  if (
    lowerId === 'role-clerk' ||
    lowerId === 'clerk' ||
    lowerId === 'court_clerk' ||
    lowerId === 'registry_clerk' ||
    (isFallbackId &&
      (lowerTitle === 'court & registry clerk' ||
        lowerTitle === 'court and registry clerk' ||
        lowerTitle === 'court clerk' ||
        lowerTitle === 'registry clerk' ||
        lowerTitle === 'legal clerk'))
  ) {
    return {
      roleId: 'role-clerk',
      role: 'clerk',
      roleTitle: cleanTitle || 'Court & Registry Clerk',
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }
  if (rawId.startsWith('role-custom-')) {
    return {
      roleId: rawId,
      role: rawId,
      roleTitle: cleanTitle || 'Custom Firm Role',
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }
  return {
    roleId: 'role-advocate',
    role: 'lawyer',
    roleTitle: cleanTitle || 'Litigation Advocate',
    isSuperAdmin: false,
    isBranchAdmin: false,
  };
}

// Helper to extract column name from PostgREST schema cache error
function extractMissingColumn(errMsg?: string): string | null {
  if (!errMsg) return null;
  const pgrstMatch = errMsg.match(/Could not find the '([^']+)' column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  const pgMatch = errMsg.match(/column "([^"]+)" of relation "[^"]+" does not exist/i);
  if (pgMatch?.[1]) return pgMatch[1];
  return null;
}

function isUuidString(val?: string | null): boolean {
  return Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(val).trim()));
}

function extractPasswordFromRollNo(rawRollNo?: string): { rollNo: string; password?: string } {
  const raw = String(rawRollNo || '');
  if (raw.includes(':::[PW]:')) {
    const parts = raw.split(':::[PW]:');
    return { rollNo: parts[0].trim(), password: parts[1]?.trim() || undefined };
  }
  return { rollNo: raw.trim() };
}

function defaultRolePassword(roleId: string): string {
  if (roleId === 'role-super-admin') return 'Admin@2026';
  if (roleId === 'role-admin') return 'Branch@2026';
  if (roleId === 'role-administration-finance' || roleId === 'role-admin-finance-assistant') return 'Finance@2026';
  if (roleId === 'role-clerk') return 'Clerk@2026';
  return 'Lawyer@2026';
}

// ==============================================================================
// User Update API Route: Atomically updates Supabase Auth user_metadata,
// public profiles table, firm_users, and local workstation DB
// ==============================================================================
const handleUserUpdate = async (req: Request, res: Response) => {
  try {
    const rawParamId = req.params?.id;
    const validParamId = rawParamId && rawParamId !== 'update' && rawParamId !== 'create' ? rawParamId : '';
    const targetId = String(req.body.userId || req.body.id || validParamId || '');
    const {
      name,
      full_name,
      email,
      role,
      roleId,
      role_id,
      roleTitle,
      role_title,
      jobTitle,
      job_title,
      branch,
      branchName,
      branch_name,
      branchId,
      branch_id,
      isSuperAdmin,
      is_super_admin,
      isBranchAdmin,
      is_branch_admin,
      isSuspended,
      is_suspended,
      suspendedReason,
      suspended_reason,
      advocateRollNo,
      advocate_roll_no,
      password,
      mustChangePassword,
      must_change_password,
      can_import_mortgages,
      canImportMortgages,
      isEmployee,
      is_employee,
      isLevel1Approver,
      is_level1_approver,
      isLevel2Approver,
      is_level2_approver,
      isFinalApprover,
      is_final_approver,
      canApproveLeave,
      can_approve_leave,
    } = req.body;

    const resolvedEmail = (email || '').trim().toLowerCase();
    const prevEmail = String(req.body.previousEmail || req.body.previous_email || '').trim().toLowerCase();
    const resolvedName = (name || full_name || '').trim();
    const rawBranchId = (branchId || branch_id || '').trim();
    const rawBranchName = (branchName || branch_name || branch || '').trim();
    const rawRoleId = sanitizeRoleValueServer(roleId || role_id || role);
    const rawRoleTitle = sanitizeRoleValueServer(roleTitle || role_title || jobTitle || job_title);
    const isSuperInput =
      isSuperAdmin !== undefined
        ? Boolean(isSuperAdmin)
        : is_super_admin !== undefined
        ? Boolean(is_super_admin)
        : undefined;
    const isBranchInput =
      isBranchAdmin !== undefined
        ? Boolean(isBranchAdmin)
        : is_branch_admin !== undefined
        ? Boolean(is_branch_admin)
        : undefined;

    const db = readDatabase();
    const actor = resolveRequestActor(req, db);
    const bearerToken = extractBearerToken(req);
    const verifiedSession = bearerToken ? await pbVerifyUserSession(bearerToken) : null;
    const verifiedPbActor = verifiedSession?.record || null;
    if (bearerToken && !verifiedPbActor && !actor.hasMatchedDbUser) {
      return res.status(401).json({ success: false, error: 'Invalid or expired authentication token.' });
    }
    if (!verifiedPbActor && !actor.hasActor) {
      return res.status(401).json({ success: false, error: 'Authentication required to update staff records.' });
    }

    const pbActorRole = verifiedPbActor
      ? resolveCanonicalRole(
          verifiedPbActor.role_id || verifiedPbActor.role,
          verifiedPbActor.role_title,
          verifiedPbActor.is_super_admin,
          verifiedPbActor.email
        )
      : null;
    const actorIsSuperAdmin = pbActorRole
      ? pbActorRole.isSuperAdmin
      : Boolean(actor.hasActor && actor.isSuperAdmin);
    const actorEmail = String(verifiedPbActor?.email || actor.email || '').trim().toLowerCase();
    const actorId = String(verifiedPbActor?.id || actor.id || '').trim();

    const existingDbUser: any = (db.users || []).find(
      (u: any) =>
        (targetId && u.id === targetId) ||
        (resolvedEmail && u.email?.toLowerCase() === resolvedEmail) ||
        (prevEmail && u.email?.toLowerCase() === prevEmail)
    );

    const effectiveEmail = resolvedEmail || prevEmail || (existingDbUser?.email || '').trim().toLowerCase();
    const lookupPreviousEmail = prevEmail || (existingDbUser?.email || '').trim().toLowerCase();

    // 1. Resolve existing PocketBase user record (prefer server superuser token when caller is verified Super Admin)
    let authUserId: string | null =
      (targetId && !targetId.startsWith('user-') ? targetId : null) ||
      (existingDbUser?.pbUserId && /^[a-zA-Z0-9]{15}$/.test(String(existingDbUser.pbUserId))
        ? String(existingDbUser.pbUserId)
        : null);
    let existingProfile: any = null;
    const superuserToken = actorIsSuperAdmin && verifiedPbActor ? await getPbSuperuserToken() : null;
    const effectivePbToken = superuserToken || verifiedSession?.token || '';

    if (effectivePbToken) {
      try {
        const candidateIds = Array.from(
          new Set(
            [authUserId, existingDbUser?.pbUserId, existingDbUser?.id]
              .map((v) => String(v || '').trim())
              .filter((v) => v && !v.startsWith('user-'))
          )
        );
        for (const cid of candidateIds) {
          const directGet = await pbRequest<any>(
            `/api/collections/users/records/${encodeURIComponent(cid)}`,
            { token: effectivePbToken }
          );
          if (directGet.ok && directGet.data?.id) {
            existingProfile = directGet.data;
            authUserId = String(directGet.data.id);
            break;
          }
        }
        if (!existingProfile && (effectiveEmail || lookupPreviousEmail)) {
          const emailCandidates = Array.from(new Set([effectiveEmail, lookupPreviousEmail].filter(Boolean)));
          for (const emCandidate of emailCandidates) {
            const filterQs = new URLSearchParams({
              filter: `email="${escapePbFilter(emCandidate)}"`,
              perPage: '1',
            }).toString();
            const filteredRes = await pbRequest<{ items?: any[] }>(
              `/api/collections/users/records?${filterQs}`,
              { token: effectivePbToken }
            );
            if (filteredRes.ok && Array.isArray(filteredRes.data?.items) && filteredRes.data.items[0]?.id) {
              existingProfile = filteredRes.data.items[0];
              authUserId = String(existingProfile.id);
              break;
            }
          }
        }
        if (!existingProfile) {
          const usersList = await pbListCollection<any>('users', effectivePbToken);
          existingProfile = usersList.find(
            (u: any) =>
              (authUserId && u.id === authUserId) ||
              (effectiveEmail && String(u.email || '').trim().toLowerCase() === effectiveEmail) ||
              (lookupPreviousEmail && String(u.email || '').trim().toLowerCase() === lookupPreviousEmail)
          );
          if (existingProfile?.id) {
            authUserId = String(existingProfile.id);
          }
        }
      } catch (lookupErr) {
        console.warn('[User Update] PocketBase user lookup notice:', lookupErr);
      }
    }

    const existingTargetRoleMeta = resolveCanonicalRole(
      existingProfile?.role_id || existingProfile?.role || existingDbUser?.roleId || existingDbUser?.role,
      existingProfile?.role_title || existingDbUser?.roleTitle,
      existingProfile?.is_super_admin ?? existingDbUser?.isSuperAdmin,
      effectiveEmail || existingProfile?.email
    );
    const existingTargetIsSuspended = Boolean(
      existingProfile?.is_suspended ?? existingDbUser?.isSuspended ?? false
    );
    const existingTargetCanImport = Boolean(
      existingTargetRoleMeta.isSuperAdmin ||
        isExplicitMortgageImportEmail(effectiveEmail || existingProfile?.email) ||
        existingProfile?.can_import_mortgages ||
        existingDbUser?.can_import_mortgages ||
        existingDbUser?.canImportMortgages
    );
    const existingTargetMustChange = Boolean(
      existingProfile?.must_change_password ?? existingDbUser?.mustChangePassword ?? false
    );
    const existingTargetIsEmployee =
      existingProfile?.is_employee !== undefined
        ? Boolean(existingProfile.is_employee)
        : (existingDbUser as any)?.isEmployee !== undefined
        ? Boolean((existingDbUser as any).isEmployee)
        : true;

    const isSelfTarget = Boolean(
      (actorId && ((authUserId && actorId === authUserId) || (targetId && actorId === targetId))) ||
        (actorEmail && effectiveEmail && actorEmail === effectiveEmail)
    );

    if (!actorIsSuperAdmin) {
      const requestedMustChange =
        mustChangePassword !== undefined
          ? Boolean(mustChangePassword)
          : must_change_password !== undefined
          ? Boolean(must_change_password)
          : undefined;
      const requestedCanImport =
        can_import_mortgages !== undefined
          ? Boolean(can_import_mortgages)
          : canImportMortgages !== undefined
          ? Boolean(canImportMortgages)
          : undefined;
      const requestedSuspended =
        isSuspended !== undefined
          ? Boolean(isSuspended)
          : is_suspended !== undefined
          ? Boolean(is_suspended)
          : undefined;
      const requestedIsEmployee =
        isEmployee !== undefined
          ? Boolean(isEmployee)
          : is_employee !== undefined
          ? Boolean(is_employee)
          : undefined;
      const requestedL1 =
        isLevel1Approver !== undefined
          ? Boolean(isLevel1Approver)
          : is_level1_approver !== undefined
          ? Boolean(is_level1_approver)
          : undefined;
      const requestedL2 =
        isLevel2Approver !== undefined
          ? Boolean(isLevel2Approver)
          : is_level2_approver !== undefined
          ? Boolean(is_level2_approver)
          : undefined;
      const requestedFinal =
        isFinalApprover !== undefined
          ? Boolean(isFinalApprover)
          : is_final_approver !== undefined
          ? Boolean(is_final_approver)
          : undefined;
      const requestedCanApprove =
        canApproveLeave !== undefined
          ? Boolean(canApproveLeave)
          : can_approve_leave !== undefined
          ? Boolean(can_approve_leave)
          : undefined;
      const existingDbUserAny = existingDbUser as any;
      const existingTargetL1 = Boolean(
        existingProfile?.is_level1_approver ?? existingDbUserAny?.isLevel1Approver ?? existingDbUserAny?.is_level1_approver ?? false
      );
      const existingTargetL2 = Boolean(
        existingProfile?.is_level2_approver ?? existingDbUserAny?.isLevel2Approver ?? existingDbUserAny?.is_level2_approver ?? false
      );
      const existingTargetFinal = Boolean(
        existingProfile?.is_final_approver ?? existingDbUserAny?.isFinalApprover ?? existingDbUserAny?.is_final_approver ?? false
      );
      const existingTargetCanApprove = Boolean(
        existingProfile?.can_approve_leave ??
          existingDbUserAny?.canApproveLeave ??
          existingDbUserAny?.can_approve_leave ??
          (existingTargetL1 || existingTargetL2 || existingTargetFinal)
      );

      const selfClearingMustChange =
        isSelfTarget && requestedMustChange === false;

      const attemptedProtectedChange =
        (isSuperInput !== undefined && isSuperInput !== existingTargetRoleMeta.isSuperAdmin) ||
        (isBranchInput !== undefined && isBranchInput !== existingTargetRoleMeta.isBranchAdmin) ||
        (requestedCanImport !== undefined && requestedCanImport !== existingTargetCanImport) ||
        (requestedSuspended !== undefined && requestedSuspended !== existingTargetIsSuspended) ||
        (requestedIsEmployee !== undefined && requestedIsEmployee !== existingTargetIsEmployee) ||
        (requestedL1 !== undefined && requestedL1 !== existingTargetL1) ||
        (requestedL2 !== undefined && requestedL2 !== existingTargetL2) ||
        (requestedFinal !== undefined && requestedFinal !== existingTargetFinal) ||
        (requestedCanApprove !== undefined && requestedCanApprove !== existingTargetCanApprove) ||
        (requestedMustChange !== undefined &&
          !selfClearingMustChange &&
          requestedMustChange !== existingTargetMustChange);

      if (attemptedProtectedChange) {
        return res.status(403).json({
          success: false,
          error: 'Restricted: Only Super Administrators can modify system access flags or account privilege settings.',
        });
      }
    }

    // Resolve canonical station and role (preserve existing values when partial update omits branch or role)
    const branchMeta =
      rawBranchId || rawBranchName
        ? resolveCanonicalBranch(rawBranchId, rawBranchName)
        : resolveCanonicalBranch(existingDbUser?.branchId, existingDbUser?.branchName);

    const roleMeta = !actorIsSuperAdmin
      ? {
          ...existingTargetRoleMeta,
          roleTitle: rawRoleTitle || existingTargetRoleMeta.roleTitle,
        }
      : rawRoleId || rawRoleTitle
      ? resolveCanonicalRole(
          rawRoleId || existingProfile?.role_id || existingProfile?.role || existingDbUser?.roleId || existingDbUser?.role,
          rawRoleTitle,
          isSuperInput,
          effectiveEmail
        )
      : resolveCanonicalRole(
          existingDbUser?.roleId || existingDbUser?.role,
          existingDbUser?.roleTitle,
          isSuperInput ?? existingDbUser?.isSuperAdmin,
          effectiveEmail
        );

    if (actorIsSuperAdmin && isBranchInput !== undefined && !roleMeta.isSuperAdmin && roleMeta.roleId !== 'role-admin') {
      roleMeta.isBranchAdmin = isBranchInput;
    }

    const finalFullName = resolvedName || existingProfile?.full_name || existingProfile?.name || existingDbUser?.name || '';
    const finalEmail = effectiveEmail || existingProfile?.email || '';
    const trimmedPassword = password && String(password).trim() ? String(password).trim() : undefined;
    const finalMustChange = !actorIsSuperAdmin
      ? isSelfTarget &&
        (mustChangePassword === false || must_change_password === false)
        ? false
        : existingTargetMustChange
      : mustChangePassword !== undefined
      ? Boolean(mustChangePassword)
      : must_change_password !== undefined
      ? Boolean(must_change_password)
      : existingDbUser?.mustChangePassword;

    const finalCanImportMortgages = !actorIsSuperAdmin
      ? existingTargetCanImport
      : roleMeta.isSuperAdmin || isExplicitMortgageImportEmail(finalEmail)
      ? true
      : can_import_mortgages !== undefined
      ? Boolean(can_import_mortgages)
      : canImportMortgages !== undefined
      ? Boolean(canImportMortgages)
      : existingProfile?.can_import_mortgages !== undefined
      ? Boolean(existingProfile.can_import_mortgages)
      : Boolean(existingDbUser?.can_import_mortgages ?? existingDbUser?.canImportMortgages ?? false);

    // 2. Update PocketBase 'users' collection when a valid record ID and bearer token exist
    const nowIso = new Date().toISOString();
    const baseRollForProfile = (
      advocateRollNo ||
      advocate_roll_no ||
      extractPasswordFromRollNo(existingDbUser?.advocateRollNo).rollNo ||
      ''
    )
      .split(':::[PW]:')[0]
      .trim();

    const pbUserPayload: Record<string, any> = actorIsSuperAdmin
      ? {
          role: roleMeta.role,
          role_id: roleMeta.roleId,
          role_title: roleMeta.roleTitle,
          branch_id: branchMeta.id,
          branch_name: branchMeta.name,
          is_super_admin: roleMeta.isSuperAdmin,
          is_branch_admin: roleMeta.isBranchAdmin,
          can_import_mortgages: finalCanImportMortgages,
        }
      : {
          ...(rawRoleTitle ? { role_title: rawRoleTitle } : {}),
          branch_id: branchMeta.id,
          branch_name: branchMeta.name,
        };
    if (finalFullName) {
      pbUserPayload.full_name = finalFullName;
      pbUserPayload.name = finalFullName;
    }
    if (actorIsSuperAdmin) {
      pbUserPayload.has_user_account = true;
      pbUserPayload.is_system_user = true;
      if (finalMustChange !== undefined) pbUserPayload.must_change_password = finalMustChange;
      if (isSuspended !== undefined || is_suspended !== undefined) {
        pbUserPayload.is_suspended = Boolean(isSuspended ?? is_suspended);
      }
      if (suspendedReason !== undefined || suspended_reason !== undefined) {
        pbUserPayload.suspended_reason = String(suspendedReason ?? suspended_reason ?? '');
      }
      if (isEmployee !== undefined || is_employee !== undefined) {
        pbUserPayload.is_employee = Boolean(isEmployee ?? is_employee);
      }
      if (isLevel1Approver !== undefined || is_level1_approver !== undefined) {
        pbUserPayload.is_level1_approver = Boolean(isLevel1Approver ?? is_level1_approver);
      }
      if (isLevel2Approver !== undefined || is_level2_approver !== undefined) {
        pbUserPayload.is_level2_approver = Boolean(isLevel2Approver ?? is_level2_approver);
      }
      if (isFinalApprover !== undefined || is_final_approver !== undefined) {
        pbUserPayload.is_final_approver = Boolean(isFinalApprover ?? is_final_approver);
      }
      if (canApproveLeave !== undefined || can_approve_leave !== undefined) {
        pbUserPayload.can_approve_leave = Boolean(canApproveLeave ?? can_approve_leave);
      } else if (
        pbUserPayload.is_level1_approver !== undefined ||
        pbUserPayload.is_level2_approver !== undefined ||
        pbUserPayload.is_final_approver !== undefined
      ) {
        pbUserPayload.can_approve_leave = Boolean(
          pbUserPayload.is_level1_approver ||
            pbUserPayload.is_level2_approver ||
            pbUserPayload.is_final_approver
        );
      }
    } else if (isSelfTarget && (mustChangePassword === false || must_change_password === false)) {
      pbUserPayload.must_change_password = false;
    }
    if (advocateRollNo !== undefined || advocate_roll_no !== undefined) {
      pbUserPayload.advocate_roll_no = baseRollForProfile;
    }
    const trimmedOldPassword =
      req.body.oldPassword && String(req.body.oldPassword).trim()
        ? String(req.body.oldPassword).trim()
        : undefined;

    if (trimmedPassword && !actorIsSuperAdmin && !isSelfTarget) {
      return res.status(403).json({
        success: false,
        error: 'Restricted: Only Super Administrators can change another user’s password.',
      });
    }

    if (trimmedPassword) {
      if (trimmedPassword.length < 8) {
        return res.status(400).json({
          success: false,
          error: 'Password must be at least 8 characters long.',
        });
      }
      pbUserPayload.password = trimmedPassword;
      pbUserPayload.passwordConfirm = trimmedPassword;
      if (trimmedOldPassword && !superuserToken) {
        pbUserPayload.oldPassword = trimmedOldPassword;
      }
    }

    const existingPbEmail = String(existingProfile?.email || lookupPreviousEmail || '').trim().toLowerCase();
    if (superuserToken) {
      pbUserPayload.verified = true;
      pbUserPayload.emailVisibility = true;
      if (finalEmail && existingPbEmail && finalEmail !== existingPbEmail) {
        pbUserPayload.email = finalEmail;
      }
    }

    let profileUpdated = false;
    let profileError: string | null = null;
    let completeProfile: any = null;

    if (effectivePbToken && authUserId) {
      const pbRes = await pbPatchUserWithFallback(authUserId, effectivePbToken, pbUserPayload);
      if (pbRes.ok && pbRes.data) {
        profileUpdated = true;
        completeProfile = pbRes.data;
      } else {
        profileError = formatServerPbError(pbRes, 'User account update failed.');
      }
    } else if (trimmedPassword) {
      profileError = 'Could not locate target user account or valid authentication session.';
    }

    if (trimmedPassword && !profileUpdated) {
      return res.status(400).json({
        success: false,
        profileUpdated: false,
        error:
          profileError ||
          'Unable to update password. Please verify the current password or contact a Super Administrator.',
      });
    }

    // 3. Sync PocketBase `employees` first (when applicable) so authoritative post-write timestamps stay ahead of PB timestamps
    let employeeUpdated = false;
    let employeeError: string | null = null;
    let resolvedSyncedEmployeeId: string | null = null;
    const finalRecordId = completeProfile?.id || authUserId || existingDbUser?.id || randomUUID();
    const hasApproverFlagWrite = Boolean(
      actorIsSuperAdmin &&
        (isLevel1Approver !== undefined ||
          is_level1_approver !== undefined ||
          isLevel2Approver !== undefined ||
          is_level2_approver !== undefined ||
          isFinalApprover !== undefined ||
          is_final_approver !== undefined ||
          canApproveLeave !== undefined ||
          can_approve_leave !== undefined)
    );
    const computedCanApproveLeave = hasApproverFlagWrite
      ? canApproveLeave !== undefined || can_approve_leave !== undefined
        ? Boolean(canApproveLeave ?? can_approve_leave)
        : Boolean(
            (isLevel1Approver ?? is_level1_approver) ||
              (isLevel2Approver ?? is_level2_approver) ||
              (isFinalApprover ?? is_final_approver)
          )
      : undefined;

    const shouldSyncEmployeeMirror = Boolean(
      hasApproverFlagWrite ||
        (actorIsSuperAdmin &&
          (rawRoleId ||
            rawRoleTitle ||
            isSuperInput !== undefined ||
            isBranchInput !== undefined ||
            rawBranchId ||
            rawBranchName ||
            resolvedName ||
            isSuspended !== undefined ||
            is_suspended !== undefined)) ||
        rawRoleTitle ||
        rawBranchId ||
        rawBranchName ||
        resolvedName
    );
    let pbEmpPatchData: any = null;
    let pbEmpTargetId = String(
      req.body?.employeeId ||
        req.body?.employee_id ||
        existingProfile?.employee_id ||
        (existingDbUser as any)?.employeeId ||
        (existingDbUser as any)?.employee_id ||
        ''
    ).trim();
    const syncedEmpNameParts = finalFullName ? finalFullName.split(/\s+/).filter(Boolean) : [];
    const syncedRolePatch: Record<string, any> = {
      ...(actorIsSuperAdmin
        ? {
            role: roleMeta.role,
            role_id: roleMeta.roleId,
            role_title: roleMeta.roleTitle,
          }
        : rawRoleTitle
        ? { role_title: rawRoleTitle }
        : {}),
      ...(rawBranchId || rawBranchName
        ? {
            branch_id: branchMeta.id,
            branch_name: branchMeta.name,
          }
        : {}),
      ...(finalFullName
        ? {
            full_name: finalFullName,
            ...(syncedEmpNameParts[0] ? { first_name: syncedEmpNameParts[0] } : {}),
            ...(syncedEmpNameParts.length > 1
              ? { last_name: syncedEmpNameParts.slice(1).join(' ') }
              : {}),
          }
        : {}),
      ...(actorIsSuperAdmin && (isSuspended !== undefined || is_suspended !== undefined)
        ? {
            status: Boolean(isSuspended ?? is_suspended) ? 'Inactive' : 'Active',
            is_active: !Boolean(isSuspended ?? is_suspended),
          }
        : {}),
    };

    if (shouldSyncEmployeeMirror && effectivePbToken) {
      try {
        let verifiedEmployeesListOk = false;
        if (!/^[a-zA-Z0-9]{15}$/.test(pbEmpTargetId)) {
          const pbEmpsMeta = await pbListCollectionWithMeta<any>('employees', effectivePbToken);
          verifiedEmployeesListOk = pbEmpsMeta.ok;
          const matchedPbEmp = pbEmpsMeta.items.find((e: any) => {
            const eid = String(e?.id || '').trim();
            const euid = String(e?.user_id || '').trim();
            const eem = String(e?.email || '').trim().toLowerCase();
            return Boolean(
              (finalRecordId && (euid === finalRecordId || eid === finalRecordId)) ||
                (targetId && (euid === targetId || eid === targetId)) ||
                (finalEmail && eem === finalEmail) ||
                (lookupPreviousEmail && eem === lookupPreviousEmail)
            );
          });
          if (matchedPbEmp?.id && /^[a-zA-Z0-9]{15}$/.test(String(matchedPbEmp.id))) {
            pbEmpTargetId = String(matchedPbEmp.id);
          }
        }
        const empPatchBody: Record<string, any> = {
          ...syncedRolePatch,
          ...(computedCanApproveLeave !== undefined
            ? { can_approve_leave: Boolean(computedCanApproveLeave) }
            : {}),
          ...(isLevel1Approver !== undefined || is_level1_approver !== undefined
            ? { is_level1_approver: Boolean(isLevel1Approver ?? is_level1_approver) }
            : {}),
          ...(isLevel2Approver !== undefined || is_level2_approver !== undefined
            ? { is_level2_approver: Boolean(isLevel2Approver ?? is_level2_approver) }
            : {}),
          ...(isFinalApprover !== undefined || is_final_approver !== undefined
            ? { is_final_approver: Boolean(isFinalApprover ?? is_final_approver) }
            : {}),
        };
        if (/^[a-zA-Z0-9]{15}$/.test(pbEmpTargetId)) {
          resolvedSyncedEmployeeId = pbEmpTargetId;
          const empPatchRes = await pbWriteEmployeeWithFieldPruning(
            'PATCH',
            `/api/collections/employees/records/${encodeURIComponent(pbEmpTargetId)}`,
            effectivePbToken,
            empPatchBody
          );
          if (empPatchRes.ok && empPatchRes.data?.id) {
            employeeUpdated = true;
            pbEmpPatchData = empPatchRes.data;
            resolvedSyncedEmployeeId = String(empPatchRes.data.id);
          } else {
            employeeError = formatServerPbError(empPatchRes, 'Employee directory update failed.');
          }
        } else if (verifiedEmployeesListOk && finalEmail) {
          const empCreateBody: Record<string, any> = {
            full_name: finalFullName || finalEmail.split('@')[0],
            first_name: syncedEmpNameParts[0] || finalFullName || finalEmail.split('@')[0],
            last_name: syncedEmpNameParts.length > 1 ? syncedEmpNameParts.slice(1).join(' ') : '',
            email: finalEmail,
            branch_id: branchMeta.id,
            branch_name: branchMeta.name,
            user_id: /^[a-zA-Z0-9]{15}$/.test(finalRecordId) ? finalRecordId : undefined,
            is_employee: true,
            has_user_account: true,
            is_system_user: true,
            status: Boolean(isSuspended ?? is_suspended ?? existingTargetIsSuspended) ? 'Inactive' : 'Active',
            is_active: !Boolean(isSuspended ?? is_suspended ?? existingTargetIsSuspended),
            ...empPatchBody,
          };
          const empCreateRes = await pbWriteEmployeeWithFieldPruning(
            'POST',
            '/api/collections/employees/records',
            effectivePbToken,
            empCreateBody
          );
          if (empCreateRes.ok && empCreateRes.data?.id) {
            employeeUpdated = true;
            pbEmpPatchData = empCreateRes.data;
            resolvedSyncedEmployeeId = String(empCreateRes.data.id);
          } else {
            employeeError = formatServerPbError(empCreateRes, 'Employee directory create failed.');
          }
        }
      } catch (empErr: any) {
        employeeError = empErr?.message || 'Employee directory sync failed.';
      }
    }

    // Compute authoritative post-write timestamp AFTER PocketBase writes so Super Admin edits always win over stale or schema-fallback PB timestamps
    const pbUserUpdatedMs = Date.parse(String(completeProfile?.updated || completeProfile?.updated_at || '')) || 0;
    const pbEmpUpdatedMs = Date.parse(String(pbEmpPatchData?.updated || pbEmpPatchData?.updated_at || '')) || 0;
    const postWriteMs = Math.max(Date.now(), pbUserUpdatedMs + 1000, pbEmpUpdatedMs + 1000);
    const postWriteIso = new Date(postWriteMs).toISOString();

    const nextApproverFlagsPatch: Record<string, any> = hasApproverFlagWrite
      ? {
          ...(isLevel1Approver !== undefined || is_level1_approver !== undefined
            ? {
                isLevel1Approver: Boolean(isLevel1Approver ?? is_level1_approver),
                is_level1_approver: Boolean(isLevel1Approver ?? is_level1_approver),
              }
            : {}),
          ...(isLevel2Approver !== undefined || is_level2_approver !== undefined
            ? {
                isLevel2Approver: Boolean(isLevel2Approver ?? is_level2_approver),
                is_level2_approver: Boolean(isLevel2Approver ?? is_level2_approver),
              }
            : {}),
          ...(isFinalApprover !== undefined || is_final_approver !== undefined
            ? {
                isFinalApprover: Boolean(isFinalApprover ?? is_final_approver),
                is_final_approver: Boolean(isFinalApprover ?? is_final_approver),
              }
            : {}),
          ...(computedCanApproveLeave !== undefined
            ? {
                canApproveLeave: computedCanApproveLeave,
                can_approve_leave: computedCanApproveLeave,
              }
            : {}),
          approverFlagsUpdatedAt: postWriteIso,
        }
      : {};

    let foundInDb = false;
    db.users = (db.users || []).map((u: any) => {
      if (
        (targetId && u.id === targetId) ||
        (authUserId && u.id === authUserId) ||
        (finalEmail && u.email?.toLowerCase() === finalEmail) ||
        (lookupPreviousEmail && u.email?.toLowerCase() === lookupPreviousEmail)
      ) {
        foundInDb = true;
        const nextSuspendedVal =
          actorIsSuperAdmin && (isSuspended !== undefined || is_suspended !== undefined)
            ? Boolean(isSuspended ?? is_suspended)
            : Boolean(u.isSuspended ?? u.is_suspended);
        return {
          ...u,
          id: finalRecordId,
          ...(authUserId ? { pbUserId: authUserId } : {}),
          name: finalFullName || u.name,
          full_name: finalFullName || u.full_name || u.name,
          email: finalEmail || u.email,
          role: roleMeta.role,
          roleId: roleMeta.roleId,
          role_id: roleMeta.roleId,
          roleTitle: roleMeta.roleTitle,
          role_title: roleMeta.roleTitle,
          jobTitle: roleMeta.roleTitle,
          job_title: roleMeta.roleTitle,
          branchName: branchMeta.name,
          branch_name: branchMeta.name,
          branchId: branchMeta.id,
          branch_id: branchMeta.id,
          isSuperAdmin: roleMeta.isSuperAdmin,
          is_super_admin: roleMeta.isSuperAdmin,
          isBranchAdmin: roleMeta.isBranchAdmin,
          is_branch_admin: roleMeta.isBranchAdmin,
          can_import_mortgages: finalCanImportMortgages,
          canImportMortgages: finalCanImportMortgages,
          isSuspended: nextSuspendedVal,
          is_suspended: nextSuspendedVal,
          status: nextSuspendedVal ? 'Inactive' : 'Active',
          isActive: !nextSuspendedVal,
          is_active: !nextSuspendedVal,
          hasUserAccount: true,
          has_user_account: true,
          isSystemUser: true,
          is_system_user: true,
          ...(resolvedSyncedEmployeeId
            ? { employeeId: resolvedSyncedEmployeeId, employee_id: resolvedSyncedEmployeeId }
            : {}),
          suspendedReason: suspendedReason !== undefined ? suspendedReason : suspended_reason !== undefined ? suspended_reason : u.suspendedReason,
          password: trimmedPassword || u.password,
          temporaryPassword: trimmedPassword ? undefined : u.temporaryPassword,
          mustChangePassword: finalMustChange !== undefined ? finalMustChange : u.mustChangePassword,
          advocateRollNo: advocateRollNo || advocate_roll_no || u.advocateRollNo,
          ...nextApproverFlagsPatch,
          ...(actorIsSuperAdmin ? { superAdminUpdatedAt: postWriteIso } : {}),
          updatedAt: postWriteIso,
          profileSynced: profileUpdated,
        };
      }
      return u;
    });

    if (!foundInDb && finalEmail) {
      const initSuspendedVal = actorIsSuperAdmin ? Boolean(isSuspended ?? is_suspended) : false;
      db.users.push({
        id: finalRecordId,
        ...(authUserId ? { pbUserId: authUserId } : {}),
        name: finalFullName || finalEmail.split('@')[0],
        full_name: finalFullName || finalEmail.split('@')[0],
        email: finalEmail,
        role: roleMeta.role,
        roleId: roleMeta.roleId,
        role_id: roleMeta.roleId,
        roleTitle: roleMeta.roleTitle,
        role_title: roleMeta.roleTitle,
        jobTitle: roleMeta.roleTitle,
        job_title: roleMeta.roleTitle,
        branchId: branchMeta.id,
        branch_id: branchMeta.id,
        branchName: branchMeta.name,
        branch_name: branchMeta.name,
        isSuperAdmin: roleMeta.isSuperAdmin,
        is_super_admin: roleMeta.isSuperAdmin,
        isBranchAdmin: roleMeta.isBranchAdmin,
        is_branch_admin: roleMeta.isBranchAdmin,
        can_import_mortgages: finalCanImportMortgages,
        canImportMortgages: finalCanImportMortgages,
        isSuspended: initSuspendedVal,
        is_suspended: initSuspendedVal,
        status: initSuspendedVal ? 'Inactive' : 'Active',
        isActive: !initSuspendedVal,
        is_active: !initSuspendedVal,
        hasUserAccount: true,
        has_user_account: true,
        isSystemUser: true,
        is_system_user: true,
        ...(resolvedSyncedEmployeeId
          ? { employeeId: resolvedSyncedEmployeeId, employee_id: resolvedSyncedEmployeeId }
          : {}),
        password: trimmedPassword || defaultRolePassword(roleMeta.roleId),
        mustChangePassword: Boolean(finalMustChange),
        advocateRollNo: advocateRollNo || advocate_roll_no || '',
        ...nextApproverFlagsPatch,
        ...(actorIsSuperAdmin ? { superAdminUpdatedAt: postWriteIso } : {}),
        updatedAt: postWriteIso,
        profileSynced: profileUpdated,
      } as any);
    }

    // Mirror updated employee into server_data/firm_database.json (db.employees)
    if (shouldSyncEmployeeMirror) {
      const mirroredEmps: any[] = Array.isArray((db as any).employees) ? [...(db as any).employees] : [];
      let matchedEmpInDb = false;
      const updatedMirroredEmps = mirroredEmps.map((emp: any) => {
        const empUid = String(emp?.user_id || '').trim();
        const empId = String(emp?.id || '').trim();
        const empEmail = String(emp?.email || '').trim().toLowerCase();
        const isMatch =
          (finalRecordId && (empUid === finalRecordId || empId === finalRecordId)) ||
          (targetId && (empUid === targetId || empId === targetId)) ||
          (pbEmpTargetId && empId === pbEmpTargetId) ||
          (finalEmail && empEmail === finalEmail) ||
          (lookupPreviousEmail && empEmail === lookupPreviousEmail);
        if (!isMatch) return emp;
        matchedEmpInDb = true;
        return {
          ...emp,
          ...(pbEmpPatchData || {}),
          ...syncedRolePatch,
          ...(nextApproverFlagsPatch.can_approve_leave !== undefined
            ? { can_approve_leave: Boolean(nextApproverFlagsPatch.can_approve_leave) }
            : {}),
          ...(nextApproverFlagsPatch.is_level1_approver !== undefined
            ? { is_level1_approver: nextApproverFlagsPatch.is_level1_approver }
            : {}),
          ...(nextApproverFlagsPatch.is_level2_approver !== undefined
            ? { is_level2_approver: nextApproverFlagsPatch.is_level2_approver }
            : {}),
          ...(nextApproverFlagsPatch.is_final_approver !== undefined
            ? { is_final_approver: nextApproverFlagsPatch.is_final_approver }
            : {}),
          ...(hasApproverFlagWrite ? { approverFlagsUpdatedAt: postWriteIso } : {}),
          updated: postWriteIso,
        };
      });
      if (matchedEmpInDb) {
        (db as any).employees = updatedMirroredEmps;
      } else if (pbEmpPatchData?.id || resolvedSyncedEmployeeId) {
        const nextDbEmps = [...mirroredEmps];
        nextDbEmps.push({
          ...(pbEmpPatchData || {
            id: resolvedSyncedEmployeeId,
            user_id: finalRecordId,
            email: finalEmail,
            has_user_account: true,
            is_system_user: true,
            is_employee: true,
          }),
          ...syncedRolePatch,
          ...nextApproverFlagsPatch,
          ...(hasApproverFlagWrite ? { approverFlagsUpdatedAt: postWriteIso } : {}),
          updated: postWriteIso,
        });
        (db as any).employees = nextDbEmps;
      }
    }
    writeDatabase(db);

    if (isSuspended !== undefined || is_suspended !== undefined) {
      pbUserPayload.is_suspended = Boolean(isSuspended ?? is_suspended);
    }
    if (suspendedReason !== undefined || suspended_reason !== undefined) {
      pbUserPayload.suspended_reason = String(suspendedReason ?? suspended_reason ?? '');
    }

    const resolvedIsSuspended =
      actorIsSuperAdmin && (isSuspended !== undefined || is_suspended !== undefined)
        ? Boolean(isSuspended ?? is_suspended)
        : existingTargetIsSuspended;
    const resolvedSuspendedReason =
      actorIsSuperAdmin && (suspendedReason !== undefined || suspended_reason !== undefined)
        ? String(suspendedReason ?? suspended_reason ?? '')
        : resolvedIsSuspended
        ? String(existingProfile?.suspended_reason || existingDbUser?.suspendedReason || '')
        : '';

    const returnedProfile = completeProfile
      ? {
          ...completeProfile,
          role: roleMeta.role,
          role_id: roleMeta.roleId,
          role_title: roleMeta.roleTitle,
          job_title: roleMeta.roleTitle,
          branch_id: branchMeta.id,
          branch_name: branchMeta.name,
          is_super_admin: roleMeta.isSuperAdmin,
          is_branch_admin: roleMeta.isBranchAdmin,
          ...(resolvedSyncedEmployeeId ? { employee_id: resolvedSyncedEmployeeId } : {}),
          is_suspended: resolvedIsSuspended,
          isSuspended: resolvedIsSuspended,
          status: resolvedIsSuspended ? 'Inactive' : 'Active',
          is_active: !resolvedIsSuspended,
          isActive: !resolvedIsSuspended,
          has_user_account: true,
          is_system_user: true,
          suspended_reason: resolvedSuspendedReason,
          suspendedReason: resolvedSuspendedReason,
          ...nextApproverFlagsPatch,
          updated_at: postWriteIso,
          updatedAt: postWriteIso,
        }
      : {
          id: finalRecordId,
          full_name: finalFullName,
          email: finalEmail,
          role: roleMeta.role,
          role_id: roleMeta.roleId,
          role_title: roleMeta.roleTitle,
          job_title: roleMeta.roleTitle,
          ...(resolvedSyncedEmployeeId ? { employee_id: resolvedSyncedEmployeeId } : {}),
          branch_id: branchMeta.id,
          branch_name: branchMeta.name,
          is_super_admin: roleMeta.isSuperAdmin,
          is_branch_admin: roleMeta.isBranchAdmin,
          can_import_mortgages: finalCanImportMortgages,
          is_suspended: resolvedIsSuspended,
          isSuspended: resolvedIsSuspended,
          status: resolvedIsSuspended ? 'Inactive' : 'Active',
          is_active: !resolvedIsSuspended,
          isActive: !resolvedIsSuspended,
          has_user_account: true,
          is_system_user: true,
          suspended_reason: resolvedSuspendedReason,
          suspendedReason: resolvedSuspendedReason,
          ...nextApproverFlagsPatch,
          updated_at: postWriteIso,
          updatedAt: postWriteIso,
        };

    const returnedUser = {
      id: finalRecordId,
      email: finalEmail,
      name: finalFullName,
      role: roleMeta.role,
      roleId: roleMeta.roleId,
      role_id: roleMeta.roleId,
      roleTitle: roleMeta.roleTitle,
      role_title: roleMeta.roleTitle,
      jobTitle: roleMeta.roleTitle,
      job_title: roleMeta.roleTitle,
      ...(resolvedSyncedEmployeeId
        ? { employeeId: resolvedSyncedEmployeeId, employee_id: resolvedSyncedEmployeeId }
        : {}),
      branchId: branchMeta.id,
      branch_id: branchMeta.id,
      branchName: branchMeta.name,
      branch_name: branchMeta.name,
      isSuperAdmin: roleMeta.isSuperAdmin,
      isBranchAdmin: roleMeta.isBranchAdmin,
      can_import_mortgages: finalCanImportMortgages,
      canImportMortgages: finalCanImportMortgages,
      isSuspended: resolvedIsSuspended,
      is_suspended: resolvedIsSuspended,
      status: resolvedIsSuspended ? 'Inactive' : 'Active',
      isActive: !resolvedIsSuspended,
      is_active: !resolvedIsSuspended,
      hasUserAccount: true,
      has_user_account: true,
      isSystemUser: true,
      is_system_user: true,
      suspendedReason: resolvedSuspendedReason || undefined,
      suspended_reason: resolvedSuspendedReason || undefined,
      advocateRollNo: advocateRollNo || advocate_roll_no || existingDbUser?.advocateRollNo || '',
      ...nextApproverFlagsPatch,
      updatedAt: postWriteIso,
    };

    return res.json({
      success: true,
      message: profileUpdated
        ? 'Staff updated successfully across central database'
        : 'Staff updated in central database',
      authUpdated: profileUpdated,
      authError: profileError,
      profileUpdated,
      profileError,
      employeeUpdated,
      employeeError,
      employeeId: resolvedSyncedEmployeeId,
      serverMirrorUpdated: true,
      profile: returnedProfile,
      user: returnedUser,
    });
  } catch (err: any) {
    console.error('Error in user update API route:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Internal user update failure' });
  }
};

// ==============================================================================
// User Provisioning API Route: Provisions credentials in PocketBase users & DB
// ==============================================================================
const handleUserCreate = async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedSession = bearerToken ? await pbVerifyUserSession(bearerToken) : null;
    const verifiedPbActor = verifiedSession?.record || null;
    if (!verifiedPbActor) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to create staff accounts.',
      });
    }
    const creatorRole = resolveCanonicalRole(
      verifiedPbActor.role_id || verifiedPbActor.role,
      verifiedPbActor.role_title,
      verifiedPbActor.is_super_admin,
      verifiedPbActor.email
    );
    if (!creatorRole.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Restricted: Only Super Administrators can create staff accounts.',
      });
    }

    const {
      name,
      full_name,
      email,
      password,
      role,
      roleId,
      role_id,
      roleTitle,
      role_title,
      jobTitle,
      job_title,
      branch,
      branchName,
      branch_name,
      branchId,
      branch_id,
      isSuperAdmin,
      is_super_admin,
      isBranchAdmin,
      is_branch_admin,
      advocateRollNo,
      advocate_roll_no,
      mustChangePassword,
      can_import_mortgages,
      canImportMortgages,
    } = req.body;

    const resolvedEmail = (email || '').trim().toLowerCase();
    const resolvedName = (name || full_name || '').trim();
    const rawPassword = (password || '').trim() || 'MK@Law2026';
    const rawRoleId = sanitizeRoleValueServer(roleId || role_id || role) || 'role-advocate';
    const rawRoleTitle = sanitizeRoleValueServer(roleTitle || role_title || jobTitle || job_title);
    const resolvedBranchId = (branchId || branch_id || '').trim();
    const resolvedBranchName = (branchName || branch_name || branch || '').trim();

    if (!resolvedEmail) {
      return res.status(400).json({ success: false, error: 'Staff email address is required.' });
    }
    if (!resolvedName) {
      return res.status(400).json({ success: false, error: 'Staff full name is required.' });
    }
    if (rawPassword.length < 8) {
      return res.status(400).json({ success: false, error: 'Password must be at least 8 characters.' });
    }

    const branchMeta = resolveCanonicalBranch(resolvedBranchId, resolvedBranchName);
    const roleMeta = resolveCanonicalRole(
      rawRoleId,
      rawRoleTitle,
      isSuperAdmin ?? is_super_admin,
      resolvedEmail
    );
    if (isBranchAdmin !== undefined || is_branch_admin !== undefined) {
      if (!roleMeta.isSuperAdmin && roleMeta.roleId !== 'role-admin') {
        roleMeta.isBranchAdmin = Boolean(isBranchAdmin ?? is_branch_admin);
      }
    }

    const finalCanImportMortgages = Boolean(
      roleMeta.isSuperAdmin ||
      isExplicitMortgageImportEmail(resolvedEmail) ||
      can_import_mortgages ||
      canImportMortgages
    );

    const baseRoll = (advocateRollNo || advocate_roll_no || '').split(':::[PW]:')[0].trim();
    const suToken = await getPbSuperuserToken();
    const effectiveCreateToken = suToken || verifiedSession!.token;
    const nowIso = new Date().toISOString();

    const pbCreatePayload: Record<string, any> = {
      email: resolvedEmail,
      emailVisibility: true,
      ...(suToken ? { verified: true } : {}),
      password: rawPassword,
      passwordConfirm: rawPassword,
      name: resolvedName,
      full_name: resolvedName,
      role: roleMeta.role,
      role_id: roleMeta.roleId,
      role_title: roleMeta.roleTitle,
      branch_name: branchMeta.name,
      branch_id: branchMeta.id,
      is_super_admin: roleMeta.isSuperAdmin,
      is_branch_admin: roleMeta.isBranchAdmin,
      can_import_mortgages: finalCanImportMortgages,
      must_change_password: Boolean(mustChangePassword ?? true),
      is_suspended: false,
      has_user_account: true,
      is_system_user: true,
      advocate_roll_no: baseRoll,
    };

    let pbCreatedRecord: any = null;
    let pbError: string | null = null;
    // Check if an auth user record with this email already exists (e.g., pre-verified user)
    let existingPbUserByEmail: any = null;
    if (effectiveCreateToken && resolvedEmail) {
      const existingUsers = await pbListCollection<any>('users', effectiveCreateToken);
      existingPbUserByEmail =
        existingUsers.find((u: any) => String(u?.email || '').trim().toLowerCase() === resolvedEmail) || null;
    }

    let pbRes: { ok: boolean; status: number; data: any | null; error?: string };
    if (existingPbUserByEmail?.id) {
      const updateExistingPayload: Record<string, any> = { ...pbCreatePayload };
      delete updateExistingPayload.email;
      pbRes = await pbPatchUserWithFallback(
        String(existingPbUserByEmail.id),
        effectiveCreateToken,
        updateExistingPayload
      );
    } else {
      pbRes = await pbRequest<any>('/api/collections/users/records', {
        method: 'POST',
        token: effectiveCreateToken,
        body: pbCreatePayload,
      });
      if (!pbRes.ok && pbRes.status === 400) {
        const dataErrors = pbRes.data?.data || {};
        const hasPasswordOrEmailErr = Boolean(
          dataErrors?.password || dataErrors?.passwordConfirm || dataErrors?.email
        );
        if (!hasPasswordOrEmailErr) {
          const fallbackRoles = getServerSchemaFallbackRoles(
            String(pbCreatePayload.role || '').toLowerCase(),
            String(pbCreatePayload.role_title || '').toLowerCase()
          );
          const retryBase: Record<string, any> = { ...pbCreatePayload };
          for (const field of SERVER_OPTIONAL_USER_FIELDS) {
            if (dataErrors?.[field]) {
              delete retryBase[field];
            }
          }
          if (dataErrors?.role_title && fallbackRoles.includes('finance_admin')) {
            retryBase.role_title = 'finance_administration';
          }
          const rolesToTry = fallbackRoles.length > 0 ? fallbackRoles : [pbCreatePayload.role];
          for (const fbRole of rolesToTry) {
            const attemptBody: Record<string, any> = { ...retryBase, role: fbRole };
            if (fbRole === 'finance_admin' && dataErrors?.role_title) {
              attemptBody.role_title = 'finance_administration';
            }
            pbRes = await pbRequest<any>('/api/collections/users/records', {
              method: 'POST',
              token: effectiveCreateToken,
              body: attemptBody,
            });
            if (pbRes.ok && pbRes.data?.id) break;
          }
        }
      }
    }
    if (pbRes.ok && pbRes.data?.id) {
      pbCreatedRecord = pbRes.data;
    } else {
      pbError = formatServerPbError(pbRes, 'Failed to create user account.');
    }

    const finalRecordId = String(pbCreatedRecord?.id || randomUUID());
    const profileSynced = Boolean(pbCreatedRecord?.id);

    const db = readDatabase();
    const newUserRecord = {
      id: finalRecordId,
      name: resolvedName,
      email: resolvedEmail,
      role: roleMeta.role,
      roleId: roleMeta.roleId,
      role_id: roleMeta.roleId,
      roleTitle: roleMeta.roleTitle,
      role_title: roleMeta.roleTitle,
      jobTitle: roleMeta.roleTitle,
      job_title: roleMeta.roleTitle,
      branchId: branchMeta.id,
      branchName: branchMeta.name,
      isSuperAdmin: roleMeta.isSuperAdmin,
      isBranchAdmin: roleMeta.isBranchAdmin,
      can_import_mortgages: finalCanImportMortgages,
      canImportMortgages: finalCanImportMortgages,
      isSuspended: false,
      is_suspended: false,
      status: 'Active',
      isActive: true,
      is_active: true,
      hasUserAccount: true,
      has_user_account: true,
      isSystemUser: true,
      is_system_user: true,
      password: rawPassword,
      temporaryPassword: rawPassword,
      mustChangePassword: Boolean(mustChangePassword ?? true),
      advocateRollNo: baseRoll,
      updatedAt: nowIso,
      profileSynced,
    };

    const existingIdx = (db.users || []).findIndex((u: any) => u.email?.toLowerCase() === resolvedEmail);
    if (existingIdx >= 0) {
      db.users[existingIdx] = { ...db.users[existingIdx], ...newUserRecord };
    } else {
      db.users = [newUserRecord, ...(db.users || [])];
    }
    clearPersistedDeletedUser(db, finalRecordId, resolvedEmail);
    const empRoleSyncPatch: Record<string, any> = {
      role: roleMeta.role,
      role_id: roleMeta.roleId,
      role_title: roleMeta.roleTitle,
      branch_id: branchMeta.id,
      branch_name: branchMeta.name,
      has_user_account: true,
      is_system_user: true,
      status: 'Active',
      is_active: true,
      ...(profileSynced ? { user_id: finalRecordId } : {}),
      updated: nowIso,
    };
    if (Array.isArray((db as any).employees)) {
      (db as any).employees = (db as any).employees.map((emp: any) => {
        const empEmail = String(emp?.email || '').trim().toLowerCase();
        const empUid = String(emp?.user_id || '').trim();
        if (
          (resolvedEmail && empEmail === resolvedEmail) ||
          (profileSynced && empUid === finalRecordId)
        ) {
          return { ...emp, ...empRoleSyncPatch };
        }
        return emp;
      });
    }
    writeDatabase(db);

    if (effectiveCreateToken) {
      try {
        const pbEmps = await pbListCollection<any>('employees', effectiveCreateToken);
        const matchedPbEmp = pbEmps.find(
          (e: any) =>
            (resolvedEmail && String(e?.email || '').trim().toLowerCase() === resolvedEmail) ||
            (profileSynced && String(e?.user_id || '').trim() === finalRecordId)
        );
        if (matchedPbEmp?.id) {
          await pbWriteEmployeeWithFieldPruning(
            'PATCH',
            `/api/collections/employees/records/${encodeURIComponent(String(matchedPbEmp.id))}`,
            effectiveCreateToken,
            empRoleSyncPatch
          ).catch(() => null);
        }
      } catch {
        // non-fatal linked employee alignment
      }
    }

    return res.json({
      success: true,
      message: profileSynced
        ? 'Staff account provisioned successfully in firm directory.'
        : 'Staff account provisioned in central firm database.',
      user: {
        ...newUserRecord,
        id: finalRecordId,
      },
      authUserCreated: profileSynced,
      authUserId: pbCreatedRecord?.id || null,
      authError: pbError,
      profileSynced,
      profileError: pbError,
      supabaseSynced: profileSynced,
      profile: pbCreatedRecord,
    });
  } catch (err: any) {
    console.error('Error in user create API route:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed to provision staff account.' });
  }
};

// Server-side PocketBase authentication proxy + central directory fallback
app.post('/api/auth/login', async (req: Request, res: Response) => {
  try {
    const rawIdentifier = String(req.body?.email || '').trim();
    const cleanEmail = rawIdentifier.toLowerCase();
    const rawPass = String(req.body?.password || '');
    const cleanPass = rawPass.trim();

    if (!cleanEmail || !rawPass) {
      return res.status(400).json({ success: false, error: 'Email and password are required.' });
    }

    const emailCandidates = Array.from(new Set([cleanEmail, rawIdentifier].filter(Boolean)));
    const passCandidates = Array.from(new Set([rawPass, cleanPass].filter(Boolean)));

    let pbAuth: { ok: boolean; status: number; data: any; error?: string } = {
      ok: false,
      status: 400,
      data: null,
      error: 'Invalid email or password.',
    };

    outerAuthLoop: for (const candidateEmail of emailCandidates) {
      for (const candidatePass of passCandidates) {
        const resAttempt = await pbRequest<any>('/api/collections/users/auth-with-password', {
          method: 'POST',
          body: { identity: candidateEmail, password: candidatePass },
        });
        pbAuth = resAttempt;
        if (resAttempt.ok && resAttempt.data?.record) {
          break outerAuthLoop;
        }
      }
    }

    const db = readDatabase();
    const dbUser = (db.users || []).find((u: any) => String(u.email || '').trim().toLowerCase() === cleanEmail);

    if (pbAuth.ok && pbAuth.data?.record) {
      const rec = pbAuth.data.record;
      if (isPersistedDeletedUser(db, rec.id, cleanEmail) || isRecentlyDeletedUser(rec.id, cleanEmail)) {
        return res.status(403).json({
          success: false,
          error: 'This account has been removed by a Super Administrator.',
        });
      }
      const dbUpdatedMs = Date.parse(String((dbUser as any)?.updatedAt || (dbUser as any)?.updated_at || '')) || 0;
      const pbUpdatedMs = Date.parse(String(rec.updated || rec.updated_at || '')) || 0;
      const preferDbSuspension = Boolean(
        dbUser &&
          (dbUser.isSuspended !== undefined || (dbUser as any).is_suspended !== undefined) &&
          (dbUpdatedMs >= pbUpdatedMs - 5000 || rec.is_suspended === undefined)
      );
      const effectiveIsSuspended = preferDbSuspension
        ? Boolean(dbUser?.isSuspended ?? (dbUser as any)?.is_suspended)
        : Boolean(rec.is_suspended ?? rec.isSuspended ?? dbUser?.isSuspended);
      if (effectiveIsSuspended) {
        return res.status(403).json({
          success: false,
          isSuspended: true,
          error: `This account is SUSPENDED: ${rec.suspended_reason || dbUser?.suspendedReason || 'Access restricted by Super Admin.'}`,
        });
      }
      const roleMeta = resolveCanonicalRole(
        rec.role_id || rec.role || dbUser?.roleId || dbUser?.role,
        rec.role_title || dbUser?.roleTitle,
        Boolean(rec.is_super_admin ?? dbUser?.isSuperAdmin),
        cleanEmail
      );
      const branchMeta = resolveCanonicalBranch(
        rec.branch_id || dbUser?.branchId,
        rec.branch_name || rec.branchName || rec.branch || dbUser?.branchName || (dbUser as any)?.branch_name || (dbUser as any)?.branch
      );
      const resolvedName = String(rec.full_name || rec.name || dbUser?.name || cleanEmail.split('@')[0]);
      const canImportMortgagesFlag = Boolean(
        roleMeta.isSuperAdmin || isExplicitMortgageImportEmail(cleanEmail) || rec.can_import_mortgages || dbUser?.can_import_mortgages
      );
      const userPayload = {
        id: String(rec.id),
        email: cleanEmail,
        name: resolvedName,
        full_name: resolvedName,
        role: roleMeta.role,
        role_id: roleMeta.roleId,
        roleId: roleMeta.roleId,
        role_title: roleMeta.roleTitle,
        roleTitle: roleMeta.roleTitle,
        branch_id: branchMeta.id,
        branchId: branchMeta.id,
        branch_name: branchMeta.name,
        branchName: branchMeta.name,
        is_super_admin: roleMeta.isSuperAdmin,
        isSuperAdmin: roleMeta.isSuperAdmin,
        is_branch_admin: roleMeta.isBranchAdmin,
        isBranchAdmin: roleMeta.isBranchAdmin,
        can_import_mortgages: canImportMortgagesFlag,
        canImportMortgages: canImportMortgagesFlag,
        must_change_password: Boolean(
          rec.must_change_password !== undefined ? rec.must_change_password : dbUser?.mustChangePassword ?? false
        ),
        mustChangePassword: Boolean(
          rec.must_change_password !== undefined ? rec.must_change_password : dbUser?.mustChangePassword ?? false
        ),
      };
      await recordLoginSessionEvent(req, {
        userId: userPayload.id,
        userName: userPayload.name,
        userEmail: userPayload.email,
        userRole: userPayload.roleTitle || userPayload.role,
        branch: userPayload.branchName,
      }).catch(() => {});

      return res.json({
        success: true,
        token: pbAuth.data.token,
        record: { ...rec, ...userPayload },
        user: userPayload,
        profile: userPayload,
      });
    }

    const pbAuthErrLower = String(pbAuth.data?.message || pbAuth.error || '').toLowerCase();
    if (
      pbAuthErrLower.includes('not verified') ||
      pbAuthErrLower.includes('unverified') ||
      pbAuthErrLower.includes('verify your email')
    ) {
      return res.status(403).json({
        success: false,
        error: 'Account is not verified. Please contact your administrator.',
      });
    }

    if (!dbUser) {
      return res.status(401).json({
        success: false,
        accountNotFound: true,
        error: formatServerPbError(pbAuth, 'Invalid email or password.'),
      });
    }

    if (Boolean(dbUser?.isSuspended)) {
      return res.status(403).json({
        success: false,
        isSuspended: true,
        error: `This account is SUSPENDED: ${dbUser?.suspendedReason || 'Access restricted by Super Admin.'}`,
      });
    }

    const expectedPasswords = [dbUser?.password, dbUser?.temporaryPassword].filter((p): p is string => Boolean(p && String(p).trim()));
    if (!expectedPasswords.includes(rawPass) && !expectedPasswords.includes(cleanPass)) {
      return res.status(401).json({
        success: false,
        invalidCredentials: true,
        error: 'Invalid email or password. Please verify your credentials.',
      });
    }

    const roleMeta = resolveCanonicalRole(dbUser?.roleId || dbUser?.role, dbUser?.roleTitle, Boolean(dbUser?.isSuperAdmin), cleanEmail);
    const branchMeta = resolveCanonicalBranch(
      dbUser?.branchId,
      dbUser?.branchName || (dbUser as any)?.branch_name || (dbUser as any)?.branch
    );
    const userPayload = {
      id: String(dbUser.id || randomUUID()),
      email: cleanEmail,
      name: String(dbUser.name || cleanEmail.split('@')[0]),
      full_name: String(dbUser.name || cleanEmail.split('@')[0]),
      role: roleMeta.role,
      role_id: roleMeta.roleId,
      roleId: roleMeta.roleId,
      role_title: roleMeta.roleTitle,
      roleTitle: roleMeta.roleTitle,
      branch_id: branchMeta.id,
      branchId: branchMeta.id,
      branch_name: branchMeta.name,
      branchName: branchMeta.name,
      is_super_admin: roleMeta.isSuperAdmin,
      isSuperAdmin: roleMeta.isSuperAdmin,
      is_branch_admin: roleMeta.isBranchAdmin,
      isBranchAdmin: roleMeta.isBranchAdmin,
      can_import_mortgages: Boolean(roleMeta.isSuperAdmin || isExplicitMortgageImportEmail(cleanEmail) || dbUser?.can_import_mortgages),
      canImportMortgages: Boolean(roleMeta.isSuperAdmin || isExplicitMortgageImportEmail(cleanEmail) || dbUser?.can_import_mortgages),
      must_change_password: Boolean(dbUser?.mustChangePassword ?? false),
      mustChangePassword: Boolean(dbUser?.mustChangePassword ?? false),
    };

    await recordLoginSessionEvent(req, {
      userId: userPayload.id,
      userName: userPayload.name,
      userEmail: userPayload.email,
      userRole: userPayload.roleTitle || userPayload.role,
      branch: userPayload.branchName,
    }).catch(() => {});

    return res.json({
      success: true,
      record: userPayload,
      user: userPayload,
      profile: userPayload,
    });
  } catch (err: any) {
    console.error('[/api/auth/login] Error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Portal authentication error' });
  }
});

// Password update endpoint synchronizing local central DB + auth user record
app.post('/api/auth/update-password', async (req: Request, res: Response) => {
  try {
    const rawEmailInput = String(req.body?.email || '').trim();
    const cleanEmail = rawEmailInput.toLowerCase();
    const userId = String(req.body?.userId || '').trim();
    const newPassword = String(req.body?.password || req.body?.newPassword || '').trim();
    const oldPassword = String(req.body?.oldPassword || '').trim();
    const syncMirrorOnly = Boolean(req.body?.syncMirrorOnly);

    if (!cleanEmail && !userId) {
      return res.status(400).json({ success: false, error: 'User identifier is required.' });
    }
    if (!syncMirrorOnly && newPassword.length < 8) {
      return res.status(400).json({ success: false, error: 'Password must be at least 8 characters.' });
    }

    const bearerToken = extractBearerToken(req);
    let verifiedSession = bearerToken ? await pbVerifyUserSession(bearerToken) : null;
    let verifiedPbActor = verifiedSession?.record || null;

    // If caller has no active bearer token (e.g. session expired or fallback login) but provided email + oldPassword,
    // verify identity directly against the auth server before allowing a self-password change.
    if (!verifiedPbActor && cleanEmail && oldPassword) {
      const emailCandidates = Array.from(new Set([cleanEmail, rawEmailInput].filter(Boolean)));
      for (const em of emailCandidates) {
        const authAttempt = await pbRequest<any>('/api/collections/users/auth-with-password', {
          method: 'POST',
          body: { identity: em, password: oldPassword },
        });
        if (authAttempt.ok && authAttempt.data?.token && authAttempt.data?.record) {
          verifiedSession = {
            token: String(authAttempt.data.token).replace(/^Bearer\s+/i, '').trim(),
            record: authAttempt.data.record,
          };
          verifiedPbActor = authAttempt.data.record;
          break;
        }
      }
    }

    if (!verifiedPbActor) {
      return res.status(401).json({
        success: false,
        error: oldPassword
          ? 'Current password is incorrect or your session has expired. Please try again.'
          : 'Your session has expired. Please sign in again to update your password.',
      });
    }

    const actorRole = resolveCanonicalRole(
      verifiedPbActor.role_id || verifiedPbActor.role,
      verifiedPbActor.role_title,
      verifiedPbActor.is_super_admin,
      verifiedPbActor.email
    );
    const actorEmail = String(verifiedPbActor.email || '').trim().toLowerCase();
    const actorId = String(verifiedPbActor.id || '').trim();
    const isSelf = Boolean(
      (userId && actorId === userId) || (cleanEmail && actorEmail === cleanEmail) || (!userId && !cleanEmail)
    );
    if (!isSelf && !actorRole.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Restricted: Only Super Administrators can change another user’s password.',
      });
    }

    const superuserToken = actorRole.isSuperAdmin ? await getPbSuperuserToken() : null;
    const effectiveToken = superuserToken || verifiedSession!.token;

    let resolvedTargetId = isSelf ? actorId : userId;
    let resolvedTargetEmail = cleanEmail || (isSelf ? actorEmail : '');
    if (!resolvedTargetId && resolvedTargetEmail) {
      const usersList = await pbListCollection<any>('users', effectiveToken);
      const found = usersList.find((u: any) => String(u.email || '').trim().toLowerCase() === resolvedTargetEmail);
      if (found?.id) {
        resolvedTargetId = String(found.id);
        resolvedTargetEmail = String(found.email || resolvedTargetEmail).trim().toLowerCase();
      }
    }

    if (!resolvedTargetId) {
      return res.status(404).json({ success: false, error: 'Target user account not found.' });
    }

    let refreshedToken: string | undefined;
    let refreshedRecord: any = null;

    if (!syncMirrorOnly) {
      const pbPayload: Record<string, any> = {
        password: newPassword,
        passwordConfirm: newPassword,
        must_change_password: false,
      };
      if (superuserToken) {
        pbPayload.verified = true;
      } else if (oldPassword) {
        pbPayload.oldPassword = oldPassword;
      }

      const pbRes = await pbPatchUserWithFallback(resolvedTargetId, effectiveToken, pbPayload);

      if (!pbRes.ok) {
        return res.status(pbRes.status === 403 ? 403 : 400).json({
          success: false,
          error: formatServerPbError(pbRes, 'Unable to update password. Please verify your current password.'),
        });
      }

      refreshedRecord = pbRes.data || null;
      const loginEmailForReauth = String(
        pbRes.data?.email || resolvedTargetEmail || actorEmail || ''
      ).trim();

      if (isSelf && loginEmailForReauth) {
        const reauthCandidates = Array.from(
          new Set([loginEmailForReauth.toLowerCase(), loginEmailForReauth].filter(Boolean))
        );
        for (const candidateEmail of reauthCandidates) {
          const reauthRes = await pbRequest<any>('/api/collections/users/auth-with-password', {
            method: 'POST',
            body: { identity: candidateEmail, password: newPassword },
          });
          if (reauthRes.ok && reauthRes.data?.token && reauthRes.data?.record) {
            refreshedToken = String(reauthRes.data.token).replace(/^Bearer\s+/i, '').trim();
            refreshedRecord = reauthRes.data.record;
            break;
          }
        }
      }
    }

    const db = readDatabase();
    db.users = (db.users || []).map((u: any) => {
      if (
        (resolvedTargetId && (u.id === resolvedTargetId || u.pbUserId === resolvedTargetId)) ||
        (resolvedTargetEmail && String(u.email || '').trim().toLowerCase() === resolvedTargetEmail)
      ) {
        return {
          ...u,
          ...(newPassword.length >= 8 ? { password: newPassword } : {}),
          temporaryPassword: undefined,
          mustChangePassword: false,
          updatedAt: new Date().toISOString(),
        };
      }
      return u;
    });
    writeDatabase(db);

    return res.json({
      success: true,
      message: 'Password updated successfully.',
      ...(refreshedToken ? { token: refreshedToken } : {}),
      ...(refreshedRecord ? { record: refreshedRecord } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: String(err?.message || 'Password update failed.').replace(/\bPocketBase\b/gi, 'server'),
    });
  }
});

const FINANCE_ADMIN_ACCOUNT_SPEC = {
  email: 'barbaranyangoma@mkadvocates.ug',
  name: 'Barbara Nyangoma',
  firstName: 'Barbara',
  lastName: 'Nyangoma',
  role: 'administration_finance',
  roleId: 'role-administration-finance',
  roleTitle: 'Administration & Finance',
  branchId: 'kla-hq',
  branchName: 'Kampala Central (Head Office)',
  isSuperAdmin: false,
  isBranchAdmin: false,
  isFinalApprover: true,
} as const;

async function ensureFinanceAdminUserProvisioned(options: {
  temporaryPassword?: string;
  mustChangePassword?: boolean;
  token?: string | null;
  onlyIfMissing?: boolean;
}): Promise<{
  success: boolean;
  created: boolean;
  profileSynced: boolean;
  user?: Record<string, any>;
  error?: string;
}> {
  const token = String(options.token || '').trim();
  const tempPass = String(options.temporaryPassword || '').trim();
  const mustChange = options.mustChangePassword !== false;
  const spec = FINANCE_ADMIN_ACCOUNT_SPEC;

  let existingPbUser: any = null;
  if (token) {
    const existingList = await pbListCollection<any>('users', token, {
      filter: `email="${escapePbFilter(spec.email)}"`,
      perPage: '10',
    });
    existingPbUser =
      existingList.find((u: any) => String(u.email || '').trim().toLowerCase() === spec.email) || null;
  }

  if (existingPbUser?.id && options.onlyIfMissing) {
    return {
      success: true,
      created: false,
      profileSynced: true,
      user: {
        id: String(existingPbUser.id),
        email: spec.email,
        name: spec.name,
        role: spec.role,
        roleId: spec.roleId,
        roleTitle: existingPbUser.role_title || spec.roleTitle,
        branchId: existingPbUser.branch_id || spec.branchId,
        branchName: existingPbUser.branch_name || spec.branchName,
        isSuperAdmin: false,
        isBranchAdmin: false,
        isFinalApprover: true,
        mustChangePassword: Boolean(existingPbUser.must_change_password),
      },
    };
  }

  if (!existingPbUser?.id && tempPass.length < 8) {
    return {
      success: false,
      created: false,
      profileSynced: false,
      error: 'A temporary password of at least 8 characters is required to provision this account.',
    };
  }

  const pbPayload: Record<string, any> = {
    email: spec.email,
    emailVisibility: true,
    verified: true,
    name: spec.name,
    full_name: spec.name,
    role: spec.role,
    role_id: spec.roleId,
    role_title: spec.roleTitle,
    branch_name: spec.branchName,
    branch_id: spec.branchId,
    is_super_admin: false,
    is_branch_admin: false,
    can_import_mortgages: false,
    is_suspended: false,
    is_employee: true,
    has_user_account: true,
    is_system_user: true,
    is_final_approver: true,
    must_change_password: mustChange,
  };
  if (tempPass.length >= 8) {
    pbPayload.password = tempPass;
    pbPayload.passwordConfirm = tempPass;
  }

  let pbRecord: any = existingPbUser;
  let pbError: string | undefined;
  let createdInPb = false;

  if (token) {
    if (existingPbUser?.id) {
      const patchRes = await pbPatchUserWithFallback(String(existingPbUser.id), token, pbPayload);
      if (patchRes.ok && patchRes.data) {
        pbRecord = patchRes.data;
      } else {
        pbError = formatServerPbError(patchRes, 'Failed to update user account record.');
      }
    } else {
      let createRes = await pbRequest<any>('/api/collections/users/records', {
        method: 'POST',
        token,
        body: pbPayload,
      });
      if (!createRes.ok && createRes.status === 400) {
        const dataErrors = createRes.data?.data || {};
        const hasPasswordOrEmailErr = Boolean(
          dataErrors?.password || dataErrors?.passwordConfirm || dataErrors?.email
        );
        if (!hasPasswordOrEmailErr) {
          const retryPayload: Record<string, any> = { ...pbPayload };
          for (const field of SERVER_OPTIONAL_USER_FIELDS) {
            if (dataErrors?.[field]) {
              delete retryPayload[field];
            }
          }
          const fallbackRoles = ['finance_admin', 'admin_finance_assistant', 'lawyer'];
          for (const fbRole of fallbackRoles) {
            const candidateBody: Record<string, any> = {
              ...retryPayload,
              role: fbRole,
              ...(fbRole === 'finance_admin' ? { role_title: 'finance_administration' } : {}),
            };
            createRes = await pbRequest<any>('/api/collections/users/records', {
              method: 'POST',
              token,
              body: candidateBody,
            });
            if (createRes.ok && createRes.data?.id) break;
          }
          if (!createRes.ok && createRes.status === 400) {
            const strippedCreatePayload: Record<string, any> = {
              ...retryPayload,
              role: 'finance_admin',
              role_title: 'finance_administration',
            };
            for (const field of SERVER_OPTIONAL_USER_FIELDS) {
              delete strippedCreatePayload[field];
            }
            createRes = await pbRequest<any>('/api/collections/users/records', {
              method: 'POST',
              token,
              body: strippedCreatePayload,
            });
            if (!createRes.ok && createRes.status === 400) {
              strippedCreatePayload.role = 'lawyer';
              createRes = await pbRequest<any>('/api/collections/users/records', {
                method: 'POST',
                token,
                body: strippedCreatePayload,
              });
            }
          }
        }
      }
      if (createRes.ok && createRes.data?.id) {
        pbRecord = {
          ...createRes.data,
          role: spec.role,
          role_id: spec.roleId,
          role_title: spec.roleTitle,
          is_super_admin: false,
          is_branch_admin: false,
        };
        createdInPb = true;
      } else {
        pbError = formatServerPbError(createRes, 'Failed to create user account record.');
      }
    }

    // Ensure matching HR employee record exists (matching user_id first, then case-insensitive normalized email) without creating duplicates
    if (pbRecord?.id) {
      const pbUserId = String(pbRecord.id).trim();
      const normSpecEmail = String(spec.email || '').trim().toLowerCase();
      await withServerEmployeeUpsertLock(async () => {
        const empListRes = await pbListCollectionWithMeta<any>('employees', token);
        if (!empListRes.ok) {
          // Never create a duplicate row if PocketBase employees could not be verified
          return;
        }
        const empList = empListRes.items;
        const isPbId = (val: string) => /^[a-zA-Z0-9]{15}$/.test(val);
        const pickBest = (candidates: any[]): any | null => {
          if (candidates.length === 0) return null;
          if (candidates.length === 1) return candidates[0];
          return [...candidates].sort((a, b) => {
            const aLinked = isPbId(String(a?.user_id || a?.userId || '').trim()) ? 1 : 0;
            const bLinked = isPbId(String(b?.user_id || b?.userId || '').trim()) ? 1 : 0;
            if (bLinked !== aLinked) return bLinked - aLinked;
            const aMs = Date.parse(String(a?.updated || a?.updated_at || '')) || 0;
            const bMs = Date.parse(String(b?.updated || b?.updated_at || '')) || 0;
            return bMs - aMs;
          })[0];
        };
        const existingEmp =
          pickBest(empList.filter((e: any) => String(e?.user_id || e?.userId || '').trim() === pbUserId)) ||
          pickBest(empList.filter((e: any) => String(e?.email || '').trim().toLowerCase() === normSpecEmail)) ||
          null;
        const empPayload = {
          first_name: spec.firstName,
          last_name: spec.lastName,
          full_name: spec.name,
          email: normSpecEmail,
          role_title: spec.roleTitle,
          department: spec.branchName,
          status: 'Active',
          user_id: pbUserId,
          is_employee: true,
          has_user_account: true,
          is_system_user: true,
          is_final_approver: true,
        };
        if (existingEmp?.id) {
          await pbRequest(`/api/collections/employees/records/${encodeURIComponent(existingEmp.id)}`, {
            method: 'PATCH',
            token,
            body: empPayload,
          }).catch(() => null);
        } else {
          await pbRequest('/api/collections/employees/records', {
            method: 'POST',
            token,
            body: empPayload,
          }).catch(() => null);
        }
      });
    }
  }

  const finalId = String(pbRecord?.id || randomUUID());
  const nowIso = new Date().toISOString();
  const db = readDatabase();
  const nextDbUser = {
    id: finalId,
    name: spec.name,
    email: spec.email,
    role: spec.role,
    roleId: spec.roleId,
    roleTitle: spec.roleTitle,
    branchId: spec.branchId,
    branchName: spec.branchName,
    isSuperAdmin: false,
    isBranchAdmin: false,
    can_import_mortgages: false,
    canImportMortgages: false,
    isSuspended: false,
    isFinalApprover: true,
    is_final_approver: true,
    mustChangePassword: mustChange,
    ...(tempPass.length >= 8 ? { password: tempPass, temporaryPassword: tempPass } : {}),
    updatedAt: nowIso,
    profileSynced: Boolean(pbRecord?.id),
  };

  const existingIdx = (db.users || []).findIndex(
    (u: any) => String(u.email || '').trim().toLowerCase() === spec.email
  );
  if (existingIdx >= 0) {
    db.users[existingIdx] = { ...db.users[existingIdx], ...nextDbUser };
  } else {
    db.users = [nextDbUser, ...(db.users || [])];
  }
  writeDatabase(db);

  const sanitizedUser = {
    id: finalId,
    name: spec.name,
    email: spec.email,
    role: spec.role,
    roleId: spec.roleId,
    roleTitle: spec.roleTitle,
    branchId: spec.branchId,
    branchName: spec.branchName,
    isSuperAdmin: false,
    isBranchAdmin: false,
    isFinalApprover: true,
    mustChangePassword: mustChange,
    profileSynced: Boolean(pbRecord?.id),
  };

  return {
    success: Boolean(pbRecord?.id || !token),
    created: createdInPb,
    profileSynced: Boolean(pbRecord?.id),
    user: sanitizedUser,
    error: pbError,
  };
}

app.post('/api/users/provision-finance-admin', async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedSession = bearerToken ? await pbVerifyUserSession(bearerToken) : null;
    const verifiedPbActor = verifiedSession?.record || null;
    if (!verifiedPbActor) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to provision the Finance & Administration account.',
      });
    }

    const actorRole = resolveCanonicalRole(
      verifiedPbActor.role_id || verifiedPbActor.role,
      verifiedPbActor.role_title,
      verifiedPbActor.is_super_admin,
      verifiedPbActor.email
    );
    if (!actorRole.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Restricted: Only Super Administrators can provision system user accounts.',
      });
    }

    const requestedTempPassword = String(
      req.body?.temporaryPassword || req.body?.password || process.env.BARBARA_TEMP_PASSWORD || ''
    ).trim();
    if (requestedTempPassword.length < 8) {
      return res.status(400).json({
        success: false,
        error: 'Please provide a temporary password of at least 8 characters.',
      });
    }

    const suToken = await getPbSuperuserToken();
    const effectiveToken = suToken || verifiedSession!.token;
    const result = await ensureFinanceAdminUserProvisioned({
      temporaryPassword: requestedTempPassword,
      mustChangePassword: req.body?.mustChangePassword !== false,
      token: effectiveToken,
      onlyIfMissing: false,
    });

    if (!result.success && !result.profileSynced) {
      return res.status(400).json({
        success: false,
        profileSynced: false,
        error: result.error || 'Failed to provision user account record.',
      });
    }

    return res.json({
      success: true,
      created: result.created,
      profileSynced: result.profileSynced,
      user: result.user,
      message: result.profileSynced
        ? 'Finance & Administration user record provisioned successfully.'
        : 'Finance & Administration record saved in central directory.',
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to provision Finance & Administration user.',
    });
  }
});

// ==============================================================================
// PocketBase "branches" Collection — Idempotent Seed & Sync Helper + Route
// ==============================================================================
interface ServerCanonicalBranchSeed {
  id: string;
  branch_id: string;
  code: string;
  name: string;
  branch_name: string;
  city: string;
  region: string;
  address: string;
  phone: string;
  email: string;
  is_active: boolean;
}

const CANONICAL_FIRM_BRANCH_SEEDS_SERVER: ServerCanonicalBranchSeed[] = [
  {
    id: 'kla-hq',
    branch_id: 'kla-hq',
    code: 'KLA',
    name: 'Kampala Office',
    branch_name: 'Kampala Central (Head Office)',
    city: 'Kampala',
    region: 'Central',
    address: 'Millennium Plaza, 2nd Floor, Plot 69 Spring Road, Bugolobi',
    phone: '+256 414 250 890',
    email: '',
    is_active: true,
  },
  {
    id: 'ftp-reg',
    branch_id: 'ftp-reg',
    code: 'FTP',
    name: 'Fort Portal Office',
    branch_name: 'Fort Portal Regional Office',
    city: 'Fort Portal',
    region: 'Western',
    address: 'Plot 12 Lugard Road, Rwenzori Commercial Chambers',
    phone: '+256 483 422 150',
    email: '',
    is_active: true,
  },
  {
    id: 'mbr-reg',
    branch_id: 'mbr-reg',
    code: 'MBR',
    name: 'Mbarara Office',
    branch_name: 'Mbarara Regional Office',
    city: 'Mbarara',
    region: 'Western',
    address: 'Plot 4 High Street, Ankole Kingdom Plaza',
    phone: '+256 485 420 310',
    email: '',
    is_active: true,
  },
  {
    id: 'msk-reg',
    branch_id: 'msk-reg',
    code: 'MSK',
    name: 'Masaka Office',
    branch_name: 'Masaka Regional Office',
    city: 'Masaka',
    region: 'Central',
    address: 'Plot 24 Elgin Road, Greater Masaka Arcade',
    phone: '+256 481 421 990',
    email: '',
    is_active: true,
  },
  {
    id: 'jnj-reg',
    branch_id: 'jnj-reg',
    code: 'JNJ',
    name: 'Jinja Office',
    branch_name: 'Jinja Regional Office',
    city: 'Jinja',
    region: 'Eastern',
    address: 'Plot 32 Main Street, Nile Crescent Building',
    phone: '+256 434 120 750',
    email: '',
    is_active: true,
  },
  {
    id: 'glu-reg',
    branch_id: 'glu-reg',
    code: 'GLU',
    name: 'Gulu Office',
    branch_name: 'Gulu Regional Office',
    city: 'Gulu',
    region: 'Northern',
    address: 'Plot 18 Awere Road, Northern Circuit Towers',
    phone: '+256 471 432 890',
    email: '',
    is_active: true,
  },
  {
    id: 'msn-reg',
    branch_id: 'msn-reg',
    code: 'MSN',
    name: 'Masindi Office',
    branch_name: 'Masindi Regional Office',
    city: 'Masindi',
    region: 'Western',
    address: 'Plot 8 Commercial Street, Bunyoro Commercial Chambers',
    phone: '+256 465 420 180',
    email: '',
    is_active: true,
  },
];

const CANONICAL_FIRM_BRANCH_SEED_MAP_SERVER = new Map<string, ServerCanonicalBranchSeed>(
  CANONICAL_FIRM_BRANCH_SEEDS_SERVER.map((seed) => [seed.id, seed])
);

function getCanonicalBranchMatchKeyServer(input: Record<string, any>): string {
  const rawId = String(input?.branch_id || input?.slug || input?.id || '').trim();
  const rawCode = String(input?.code || '').trim().toLowerCase();
  const rawName = String(input?.name || input?.branch_name || input?.city || '').trim();
  const combined = `${rawId} ${rawCode} ${rawName} ${String(input?.branch_name || '')} ${String(input?.city || '')}`.toLowerCase();

  if (rawId && CANONICAL_FIRM_BRANCH_SEED_MAP_SERVER.has(rawId)) return rawId;
  if (rawCode === 'kla' || combined.includes('kampala') || combined.includes('head office') || /\bkla\b/.test(combined)) return 'kla-hq';
  if (rawCode === 'ftp' || combined.includes('fort portal') || combined.includes('fort-portal') || /\bftp\b/.test(combined)) return 'ftp-reg';
  if (rawCode === 'mbr' || combined.includes('mbarara') || /\bmbr\b/.test(combined)) return 'mbr-reg';
  if (rawCode === 'msk' || combined.includes('masaka') || /\bmsk\b/.test(combined)) return 'msk-reg';
  if (rawCode === 'jnj' || combined.includes('jinja') || /\bjnj\b/.test(combined)) return 'jnj-reg';
  if (rawCode === 'glu' || combined.includes('gulu') || /\bglu\b/.test(combined)) return 'glu-reg';
  if (rawCode === 'msn' || combined.includes('masindi') || /\bmsn\b/.test(combined)) return 'msn-reg';

  if (rawId && (rawId.startsWith('br-') || rawId.includes('-'))) return rawId.toLowerCase();
  const normalizedName = rawName
    .toLowerCase()
    .replace(/\b(regional|central|head|branch|office)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (normalizedName) return `custom:${normalizedName}`;
  if (rawCode) return `code:${rawCode}`;
  return rawId.toLowerCase();
}

function buildPbBranchPayloadServer(input: Record<string, any>): Record<string, any> {
  const key = getCanonicalBranchMatchKeyServer(input);
  const seed = CANONICAL_FIRM_BRANCH_SEED_MAP_SERVER.get(key);
  const canonical = resolveCanonicalBranch(
    String(input?.branch_id || input?.id || seed?.id || ''),
    String(input?.name || input?.branch_name || input?.city || seed?.name || '')
  );
  const branchId = seed?.branch_id || String(input?.branch_id || input?.id || canonical.id || '').trim().slice(0, 80);
  const displayName = String(input?.name || seed?.name || canonical.name || branchId).trim().slice(0, 120);
  const branchLabel = String(seed?.branch_name || input?.branch_name || canonical.name || displayName).trim().slice(0, 140);
  const code = String(seed?.code || input?.code || branchId.slice(0, 3)).trim().toUpperCase().slice(0, 16);
  const region = String(seed?.region || input?.region || input?.city || '').trim().slice(0, 80);

  return {
    branch_id: branchId,
    code,
    name: displayName,
    branch_name: branchLabel,
    address: String(input?.address ?? seed?.address ?? '').trim().slice(0, 240),
    phone: String(input?.phone ?? seed?.phone ?? '').trim().slice(0, 60),
    email: String(input?.email ?? seed?.email ?? '').trim().slice(0, 120),
    region,
    is_active: input?.is_active !== undefined ? Boolean(input.is_active) : true,
  };
}

async function pbListAllBranchesServer(token?: string): Promise<{ ok: boolean; items: any[]; status: number; error?: string }> {
  const items: any[] = [];
  for (let page = 1; page <= 10; page++) {
    let res = await pbRequest<any>(`/api/collections/branches/records?page=${page}&perPage=100&sort=name`, { token });
    if (!res.ok && res.status === 400) {
      res = await pbRequest<any>(`/api/collections/branches/records?page=${page}&perPage=100`, { token });
    }
    if (!res.ok) {
      return { ok: false, items, status: res.status, error: res.error };
    }
    const pageItems = Array.isArray(res.data?.items) ? res.data.items : [];
    items.push(...pageItems);
    const totalPages = Number(res.data?.totalPages || 0);
    if (pageItems.length === 0 || (totalPages > 0 && page >= totalPages) || pageItems.length < 100) {
      break;
    }
  }
  return { ok: true, items, status: 200 };
}

async function pbWriteBranchRecordServer(
  mode: 'create' | 'update',
  payload: Record<string, any>,
  token?: string,
  recordId?: string
): Promise<{ ok: boolean; record: any | null; status: number; unauthorized?: boolean; error?: string }> {
  const candidate: Record<string, any> = { ...payload };
  const pathUrl =
    mode === 'update' && recordId
      ? `/api/collections/branches/records/${encodeURIComponent(recordId)}`
      : '/api/collections/branches/records';
  const method = mode === 'update' && recordId ? 'PATCH' : 'POST';

  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await pbRequest<any>(pathUrl, { method, token, body: candidate });
    if (res.ok && res.data) {
      return { ok: true, record: res.data, status: res.status };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, record: null, status: res.status, unauthorized: true, error: res.error };
    }
    if (res.status === 400 && res.data?.data && typeof res.data.data === 'object') {
      const errorKeys = Object.keys(res.data.data);
      const badFields = errorKeys.filter((k) => k !== 'name' && k in candidate);
      if (badFields.length > 0) {
        badFields.forEach((field) => {
          delete candidate[field];
        });
        continue;
      }
      if (errorKeys.length === 0) {
        return {
          ok: false,
          record: null,
          status: res.status,
          unauthorized: true,
          error: formatServerPbError(res, 'Server rejected branch write (permission rule).'),
        };
      }
    }
    return {
      ok: false,
      record: null,
      status: res.status,
      error: formatServerPbError(res, 'Branch write failed.'),
    };
  }
  return { ok: false, record: null, status: 400, error: 'Branch write failed after pruning rejected fields.' };
}

let pbBranchSyncInFlight: Promise<{
  success: boolean;
  seededCount: number;
  updatedCount: number;
  existingCount: number;
  totalCount: number;
  skippedUnauthorized?: boolean;
  branches: any[];
  error?: string;
}> | null = null;

async function syncFirmBranchesToPocketBase(options: {
  token?: string;
  onlyIfMissing?: boolean;
  branches?: Array<Record<string, any>>;
} = {}) {
  if (pbBranchSyncInFlight) {
    return pbBranchSyncInFlight;
  }

  const run = async () => {
    try {
      const listRes = await pbListAllBranchesServer(options.token);
      if (!listRes.ok) {
        return {
          success: false,
          seededCount: 0,
          updatedCount: 0,
          existingCount: 0,
          totalCount: 0,
          branches: [],
          error: listRes.error || `Branch directory lookup failed (HTTP ${listRes.status})`,
        };
      }

      const existingByKey = new Map<string, any>();
      for (const row of listRes.items) {
        const key = getCanonicalBranchMatchKeyServer(row);
        if (key && !existingByKey.has(key)) {
          existingByKey.set(key, row);
        }
      }

      const targetMap = new Map<string, Record<string, any>>();
      for (const seed of CANONICAL_FIRM_BRANCH_SEEDS_SERVER) {
        targetMap.set(seed.id, { ...seed });
      }
      if (Array.isArray(options.branches)) {
        for (const extra of options.branches.slice(0, 30)) {
          if (!extra || typeof extra !== 'object') continue;
          const key = getCanonicalBranchMatchKeyServer(extra);
          if (!key) continue;
          const base = targetMap.get(key);
          if (!base) {
            if (String(extra.name || extra.city || '').trim()) {
              targetMap.set(key, {
                id: String(extra.id || extra.branch_id || '').trim(),
                name: String(extra.name || '').trim(),
                city: String(extra.city || '').trim(),
                address: String(extra.address || '').trim(),
                phone: String(extra.phone || '').trim(),
                email: String(extra.email || '').trim(),
                region: String(extra.region || extra.city || '').trim(),
                is_active: true,
              });
            }
          } else {
            targetMap.set(key, {
              ...base,
              address: String(extra.address || base.address || '').trim(),
              phone: String(extra.phone || base.phone || '').trim(),
            });
          }
        }
      }

      const existingCount = existingByKey.size;
      let seededCount = 0;
      let updatedCount = 0;
      let skippedUnauthorized = false;

      for (const [key, branchEntry] of targetMap.entries()) {
        const existing = existingByKey.get(key);
        const payload = buildPbBranchPayloadServer(branchEntry);

        if (existing?.id) {
          if (options.onlyIfMissing !== false) {
            continue;
          }
          const needsUpdate =
            (!existing.branch_id && payload.branch_id) ||
            (!existing.code && payload.code) ||
            (!existing.branch_name && payload.branch_name) ||
            (!existing.region && payload.region) ||
            (payload.address && existing.address !== payload.address) ||
            (payload.phone && existing.phone !== payload.phone) ||
            (payload.name && existing.name !== payload.name);
          if (!needsUpdate) {
            continue;
          }
          const upd = await pbWriteBranchRecordServer('update', payload, options.token, existing.id);
          if (upd.ok && upd.record) {
            updatedCount += 1;
            existingByKey.set(key, upd.record);
          } else if (upd.unauthorized) {
            skippedUnauthorized = true;
            break;
          }
          continue;
        }

        const crt = await pbWriteBranchRecordServer('create', payload, options.token);
        if (crt.ok && crt.record) {
          seededCount += 1;
          existingByKey.set(key, crt.record);
        } else if (crt.unauthorized) {
          skippedUnauthorized = true;
          break;
        }
      }

      return {
        success: !skippedUnauthorized || existingByKey.size > 0,
        seededCount,
        updatedCount,
        existingCount,
        totalCount: existingByKey.size,
        skippedUnauthorized,
        branches: Array.from(existingByKey.values()),
      };
    } catch (err: any) {
      return {
        success: false,
        seededCount: 0,
        updatedCount: 0,
        existingCount: 0,
        totalCount: 0,
        branches: [],
        error: err?.message || 'Branch sync failed.',
      };
    } finally {
      pbBranchSyncInFlight = null;
    }
  };

  pbBranchSyncInFlight = run();
  return pbBranchSyncInFlight;
}

app.post('/api/branches/sync', async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedPbActor = bearerToken ? await pbVerifyUserToken(bearerToken) : null;
    if (!verifiedPbActor) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to sync branch records.',
      });
    }

    const actorRole = resolveCanonicalRole(
      verifiedPbActor.role_id || verifiedPbActor.role,
      verifiedPbActor.role_title,
      verifiedPbActor.is_super_admin,
      verifiedPbActor.email
    );
    const allowedSyncRoles = new Set([
      'super_admin',
      'managing_partner',
      'branch_admin',
      'administration_finance',
      'admin_finance_assistant',
    ]);
    const canSyncBranches =
      actorRole.isSuperAdmin ||
      actorRole.isBranchAdmin ||
      allowedSyncRoles.has(String(actorRole.role || '').toLowerCase());

    if (!canSyncBranches) {
      return res.status(403).json({
        success: false,
        error: 'Restricted: Branch directory synchronization requires administrator privileges.',
      });
    }

    const suToken = await getPbSuperuserToken();
    const effectiveToken = suToken || bearerToken;
    const onlyIfMissing = req.body?.onlyIfMissing !== false;
    const extraBranches = Array.isArray(req.body?.branches) ? req.body.branches : undefined;

    const result = await syncFirmBranchesToPocketBase({
      token: effectiveToken,
      onlyIfMissing,
      branches: extraBranches,
    });

    if (!result.success && result.skippedUnauthorized) {
      return res.status(200).json({
        success: false,
        skippedUnauthorized: true,
        seededCount: result.seededCount,
        updatedCount: result.updatedCount,
        existingCount: result.existingCount,
        totalCount: result.totalCount,
        branches: result.branches,
        message: 'Branch directory requires administrator privileges to create missing rows.',
      });
    }

    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: String(err?.message || 'Failed to sync firm branches.').replace(/\bPocketBase\b/gi, 'server'),
    });
  }
});

app.post(['/api/users/create', '/api/users', '/api/staff/create'], handleUserCreate);
app.post(['/api/users/:id', '/api/users/update', '/api/staff/:id', '/api/staff/update'], handleUserUpdate);
app.put(['/api/users/:id', '/api/users/update', '/api/staff/:id', '/api/staff/update'], handleUserUpdate);
app.patch(['/api/users/:id', '/api/users/update', '/api/staff/:id', '/api/staff/update'], handleUserUpdate);
const handleUserDelete = async (req: Request, res: Response) => {
  try {
    const rawParamId = String(req.params.id || '').trim();
    const targetId = rawParamId && rawParamId !== 'by-email' ? rawParamId : '';
    const rawEmail = String(req.query.email || req.body?.email || '').trim().toLowerCase();
    const rawEmployeeId = String(
      req.query.employeeId || req.body?.employeeId || req.body?.employee_id || ''
    ).trim();
    const db = readDatabase();
    const actor = resolveRequestActor(req, db);
    const bearerToken = extractBearerToken(req);
    const verifiedSession = bearerToken ? await pbVerifyUserSession(bearerToken) : null;
    const verifiedPbActor = verifiedSession?.record || null;

    if (bearerToken && !verifiedPbActor && !actor.hasMatchedDbUser) {
      return res.status(401).json({ success: false, error: 'Invalid or expired authentication token.' });
    }

    const pbActorRole = verifiedPbActor
      ? resolveCanonicalRole(
          verifiedPbActor.role_id || verifiedPbActor.role,
          verifiedPbActor.role_title,
          verifiedPbActor.is_super_admin,
          verifiedPbActor.email
        )
      : null;
    const isStrictPbSuperAdmin = Boolean(
      verifiedPbActor &&
        pbActorRole?.isSuperAdmin &&
        (String(verifiedPbActor.email || '').trim().toLowerCase() === 'infosightug@gmail.com' ||
          verifiedPbActor.is_super_admin === true ||
          pbActorRole.role === 'super_admin' ||
          pbActorRole.roleId === 'role-super-admin')
    );
    const isStrictFallbackSuperAdmin = Boolean(
      !verifiedPbActor &&
        actor.hasActor &&
        actor.isSuperAdmin &&
        (actor.email === 'infosightug@gmail.com' ||
          actor.role === 'super_admin' ||
          actor.roleId === 'role-super-admin')
    );
    if (!isStrictPbSuperAdmin && !isStrictFallbackSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Restricted: Only Super Administrators can delete staff or employee records.',
      });
    }

    const matched = (db.users || []).find(
      (u) =>
        (targetId && (u.id === targetId || String((u as any).employeeId || '') === targetId)) ||
        (rawEmployeeId && String((u as any).employeeId || '') === rawEmployeeId) ||
        (rawEmail && u.email?.toLowerCase() === rawEmail)
    );
    const effectiveEmail = rawEmail || String(matched?.email || '').trim().toLowerCase();

    if (effectiveEmail === 'infosightug@gmail.com' || targetId === 'user-admin') {
      return res.status(403).json({ success: false, error: 'Primary Firm Owner account cannot be deleted.' });
    }

    const superuserToken = await getPbSuperuserToken();
    const effectivePbToken = superuserToken || verifiedSession?.token || '';
    const isPbId = (val: string) => /^[a-zA-Z0-9]{15}$/.test(val);

    let pbUserRecord: any = null;
    const deletedUserIds = new Set<string>();
    const deletedEmployeeIds = new Set<string>();
    let pbUsersDeleted = false;
    let pbEmployeesDeleted = false;

    if (effectivePbToken) {
      const matchedPbUsers: any[] = [];
      const addMatchedPbUser = (u: any) => {
        if (!u?.id) return;
        const uid = String(u.id).trim();
        if (!uid) return;
        if (!matchedPbUsers.some((existing) => String(existing.id).trim() === uid)) {
          matchedPbUsers.push(u);
        }
        if (!pbUserRecord) pbUserRecord = u;
      };

      if (targetId && isPbId(targetId)) {
        const directUser = await pbRequest<any>(
          `/api/collections/users/records/${encodeURIComponent(targetId)}`,
          { token: effectivePbToken }
        );
        if (directUser.ok && directUser.data?.id) {
          addMatchedPbUser(directUser.data);
        }
      }
      if (effectiveEmail) {
        const usersByEmail = await pbListCollection<any>('users', effectivePbToken, {
          filter: `email="${escapePbFilter(effectiveEmail)}"`,
        });
        usersByEmail.forEach(addMatchedPbUser);
      }

      const resolvedUserEmail =
        effectiveEmail ||
        String(
          matchedPbUsers.find((u) => u?.email)?.email || pbUserRecord?.email || ''
        )
          .trim()
          .toLowerCase();
      if (resolvedUserEmail === 'infosightug@gmail.com') {
        return res.status(403).json({ success: false, error: 'Primary Firm Owner account cannot be deleted.' });
      }

      // Discover all matching PocketBase `employees` records first so any linked `user_id` is also deleted
      const localDbEmployees: any[] = Array.isArray((db as any).employees) ? (db as any).employees : [];
      const matchedLocalEmpIds = localDbEmployees
        .filter((e: any) => {
          const eid = String(e?.id || '').trim();
          const uid = String(e?.user_id || e?.userId || '').trim();
          const em = String(e?.email || '').trim().toLowerCase();
          return Boolean(
            (rawEmployeeId && eid === rawEmployeeId) ||
              (targetId && (eid === targetId || uid === targetId)) ||
              (resolvedUserEmail && em === resolvedUserEmail)
          );
        })
        .map((e: any) => String(e?.id || '').trim())
        .filter(Boolean);

      const empIdHints = new Set(
        [
          rawEmployeeId,
          ...matchedPbUsers.map((u) => String(u?.employee_id || u?.employeeId || '').trim()),
          String((matched as any)?.employeeId || (matched as any)?.employee_id || '').trim(),
          ...matchedLocalEmpIds,
        ].filter(Boolean)
      );
      const userIdHints = new Set(
        [
          targetId,
          ...matchedPbUsers.map((u) => String(u.id).trim()),
          String((matched as any)?.userId || (matched as any)?.user_id || '').trim(),
        ].filter(Boolean)
      );

      const employees = await pbListCollection<any>('employees', effectivePbToken);
      const matchingEmployees = employees.filter((e: any) => {
        if (!e?.id) return false;
        const eid = String(e.id).trim();
        const linkedUid = String(e.user_id || e.userId || '').trim();
        const empEmail = String(e.email || '').trim().toLowerCase();
        return Boolean(
          (eid && (empIdHints.has(eid) || userIdHints.has(eid))) ||
            (linkedUid && userIdHints.has(linkedUid)) ||
            (resolvedUserEmail && empEmail === resolvedUserEmail)
        );
      });

      const pbUserIdsToDelete = new Set<string>();
      matchedPbUsers.forEach((u) => {
        const uid = String(u.id).trim();
        if (isPbId(uid)) pbUserIdsToDelete.add(uid);
      });
      if (targetId && isPbId(targetId) && !matchingEmployees.some((e) => String(e.id).trim() === targetId)) {
        pbUserIdsToDelete.add(targetId);
      }
      matchingEmployees.forEach((emp) => {
        const linkedUid = String(emp?.user_id || emp?.userId || '').trim();
        if (isPbId(linkedUid)) pbUserIdsToDelete.add(linkedUid);
      });

      // 1. Delete ALL matching PocketBase `users` records
      for (const uid of pbUserIdsToDelete) {
        const pbUserDeletePath = `/api/collections/users/records/${encodeURIComponent(uid)}`;
        const pbDel = await pbRequest<any>(pbUserDeletePath, {
          method: 'DELETE',
          token: effectivePbToken,
        });
        if (!pbDel.ok && pbDel.status !== 404) {
          const failingUrl = `${POCKETBASE_URL}${pbUserDeletePath}`;
          return res.status(pbDel.status >= 400 ? pbDel.status : 400).json({
            success: false,
            error: `${formatServerPbError(pbDel, 'Unable to delete user account.')} (HTTP ${pbDel.status || 'ERR'})`,
            failingUrl,
            status: pbDel.status,
          });
        }
        deletedUserIds.add(uid);
      }
      pbUsersDeleted = true;

      // 2. Cascade-delete ALL matching PocketBase `employees` records
      const pbEmpIdsToDelete = new Set<string>();
      matchingEmployees.forEach((emp) => {
        const eid = String(emp?.id || '').trim();
        if (eid) pbEmpIdsToDelete.add(eid);
      });
      empIdHints.forEach((hintId) => {
        if (isPbId(hintId)) pbEmpIdsToDelete.add(hintId);
      });

      for (const empId of pbEmpIdsToDelete) {
        const pbEmpDeletePath = `/api/collections/employees/records/${encodeURIComponent(empId)}`;
        const empDel = await pbRequest<any>(pbEmpDeletePath, {
          method: 'DELETE',
          token: effectivePbToken,
        });
        if (!empDel.ok && empDel.status !== 404) {
          const failingUrl = `${POCKETBASE_URL}${pbEmpDeletePath}`;
          return res.status(empDel.status >= 400 ? empDel.status : 400).json({
            success: false,
            error: `${formatServerPbError(empDel, 'Unable to delete employee record.')} (HTTP ${empDel.status || 'ERR'})`,
            failingUrl,
            status: empDel.status,
          });
        }
        deletedEmployeeIds.add(empId);
      }
      pbEmployeesDeleted = true;
    }

    const deletedUserIdList = Array.from(deletedUserIds);
    const deletedEmployeeIdList = Array.from(deletedEmployeeIds);
    const primaryDeletedId = deletedUserIdList[0] || targetId || deletedEmployeeIdList[0] || '';
    const finalEmail = effectiveEmail || String(pbUserRecord?.email || '').trim().toLowerCase();
    const deletedIds = new Set(
      [targetId, rawEmployeeId, ...deletedUserIdList, ...deletedEmployeeIdList].filter(Boolean)
    );
    persistDeletedUser(db, primaryDeletedId, finalEmail);
    deletedIds.forEach((delId) => {
      persistDeletedUser(db, delId, finalEmail);
    });

    const matchesDeletedIdentity = (record: any): boolean => {
      if (!record || typeof record !== 'object') return false;
      const recEmail = String(
        record.email || record.userEmail || record.user_email || ''
      )
        .trim()
        .toLowerCase();
      if (finalEmail && recEmail === finalEmail) return true;
      const recIds = [
        record.id,
        record.userId,
        record.user_id,
        record.employeeId,
        record.employee_id,
      ]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      return recIds.some((rid) => deletedIds.has(rid));
    };

    // Clean ALL central server DB stores: users, employees, branch staff lists, and login sessions
    db.users = (db.users || []).filter((u) => !matchesDeletedIdentity(u));
    if (Array.isArray((db as any).employees)) {
      (db as any).employees = (db as any).employees.filter((e: any) => !matchesDeletedIdentity(e));
    }
    if (Array.isArray(db.branches)) {
      db.branches = db.branches.map((branch: any) =>
        Array.isArray(branch?.staff)
          ? { ...branch, staff: branch.staff.filter((s: any) => !matchesDeletedIdentity(s)) }
          : branch
      );
    }
    if (Array.isArray(db.loginSessions)) {
      db.loginSessions = db.loginSessions.filter((sess: any) => !matchesDeletedIdentity(sess));
    }

    writeDatabase(db);
    return res.json({
      success: true,
      deletedId: primaryDeletedId,
      deletedUserIds: deletedUserIdList,
      deletedEmployeeIds: deletedEmployeeIdList,
      pbUsersDeleted,
      pbEmployeesDeleted,
      email: finalEmail || undefined,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to delete user.' });
  }
};
app.delete(['/api/users/:id', '/api/staff/:id'], handleUserDelete);
app.post(['/api/users/:id/delete', '/api/staff/:id/delete'], handleUserDelete);

// Fresh profiles endpoint: queries PocketBase users collection + local DB and returns normalized merged list
app.get(['/api/profiles', '/api/users/profiles'], async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedSession = bearerToken ? await pbVerifyUserSession(bearerToken) : null;
    const verifiedPbActor = verifiedSession?.record || null;
    if (!verifiedPbActor) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to load staff profiles.',
      });
    }
    const superuserToken = await getPbSuperuserToken();
    const effectiveReadToken = superuserToken || verifiedSession!.token;
    const authMode = superuserToken ? 'superuser' : 'forwarded_user';

    const [pbUsersResult, pbEmployeesResult] = await Promise.all([
      pbListCollectionWithMeta<any>('users', effectiveReadToken, { sort: '-created' }),
      pbListCollectionWithMeta<any>('employees', effectiveReadToken),
    ]);
    const pbUsers = pbUsersResult.items;
    const pbEmployees = pbEmployeesResult.items;
    const verifiedRoleMeta = verifiedPbActor
      ? resolveCanonicalRole(
          verifiedPbActor.role_id || verifiedPbActor.role,
          verifiedPbActor.role_title,
          verifiedPbActor.is_super_admin,
          verifiedPbActor.email
        )
      : null;
    // PocketBase `users` listRule can restrict regular user tokens (returning 1 row) when no `_superusers`
    // admin token is configured. Treat a live PocketBase list as authoritative when using `_superusers` OR
    // when a verified Super Admin received multiple live rows (> 1 proves listRule did not restrict to self).
    const isAuthoritativePbList = Boolean(
      pbUsersResult.ok &&
        (superuserToken || (verifiedRoleMeta?.isSuperAdmin && pbUsers.length > 1))
    );
    const isAuthoritativePbEmployees = Boolean(
      pbEmployeesResult.ok &&
        (superuserToken || (verifiedRoleMeta?.isSuperAdmin && pbEmployees.length > 1))
    );

    // Mirror verified PocketBase users & employees into central firm_database.json so non-super-admin
    // devices (e.g. Janet on another computer) always have the full firm directory even without PB admin env vars.
    if (pbUsers.length > 0 && (superuserToken || verifiedRoleMeta?.isSuperAdmin || pbUsers.length > 1)) {
      upsertMirroredUsersToDb(pbUsers);
    }
    if (Array.isArray(pbEmployees) && pbEmployees.length > 0) {
      upsertMirroredEmployeesToDb(pbEmployees, {
        pruneMissing: isAuthoritativePbEmployees,
      });
    }

    const db = readDatabase();
    const mirroredDbEmployees: any[] = Array.isArray((db as any).employees) ? (db as any).employees : [];
    // mirroredDbEmployees was just refreshed via upsertMirroredEmployeesToDb with preserved approver flags,
    // so place mirroredDbEmployees first to ensure server-saved approverFlagsUpdatedAt/flags are never masked by raw PB rows.
    const combinedEmployees = [...mirroredDbEmployees, ...(pbEmployees || [])];

    const empByEmail = new Map<string, any>();
    const empByUserId = new Map<string, any>();
    const empById = new Map<string, any>();
    combinedEmployees.forEach((e: any) => {
      const em = String(e.email || '').trim().toLowerCase();
      if (em && !empByEmail.has(em)) empByEmail.set(em, e);
      if (e.user_id && !empByUserId.has(String(e.user_id))) empByUserId.set(String(e.user_id), e);
      if (e.id && !empById.has(String(e.id))) empById.set(String(e.id), e);
    });
    const pbLiveIds = new Set(pbUsers.map((p: any) => String(p?.id || '').trim()).filter(Boolean));
    const pbLiveEmails = new Set(
      pbUsers.map((p: any) => String(p?.email || '').trim().toLowerCase()).filter(Boolean)
    );

    // Only prune db.users against PocketBase when PocketBase genuinely returned a full authoritative users list
    if (isAuthoritativePbList) {
      const beforeCount = (db.users || []).length;
      const prunedUsers = (db.users || []).filter((u: any) => {
        const uid = String(u?.id || '').trim();
        const em = String(u?.email || '').trim().toLowerCase();
        const existsInPb = Boolean((uid && pbLiveIds.has(uid)) || (em && pbLiveEmails.has(em)));
        if (!existsInPb) {
          persistDeletedUser(db, uid, em);
        }
        return existsInPb;
      });
      if (prunedUsers.length !== beforeCount) {
        db.users = prunedUsers;
        writeDatabase(db);
      }
    }

    const isExcludedDuplicateProfile = (rec: any): boolean => {
      if (!rec || typeof rec !== 'object') return false;
      const em = String(rec.email || '').trim().toLowerCase();
      if (em === 'liliankobusingye@mkadvocates.ug') return true;
      const fullNorm = String(rec.full_name || rec.fullName || rec.name || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
      const combinedNorm = `${String(rec.first_name || rec.firstName || '').trim()} ${String(
        rec.last_name || rec.lastName || ''
      ).trim()}`
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
      return fullNorm === 'lilian kobusingye' || combinedNorm === 'lilian kobusingye';
    };

    const dbUsersByEmail = new Map<string, any>();
    const dbUsersById = new Map<string, any>();
    (db.users || []).forEach((u: any) => {
      if (
        isExcludedDuplicateProfile(u) ||
        isRecentlyDeletedUser(u?.id, u?.email) ||
        isPersistedDeletedUser(db, u?.id, u?.email)
      ) {
        return;
      }
      const em = String(u.email || '').trim().toLowerCase();
      if (em) dbUsersByEmail.set(em, { ...u, full_name: u.name });
      if (u.id) dbUsersById.set(String(u.id), { ...u, full_name: u.name });
    });

    const mergedByEmail = new Map<string, any>();

    // When PocketBase users listRule restricts visibility to self, seed from central db.users + active PocketBase employees
    if (!isAuthoritativePbList) {
      dbUsersByEmail.forEach((u, em) => {
        mergedByEmail.set(em, u);
      });

      combinedEmployees.forEach((emp: any) => {
        if (isExcludedDuplicateProfile(emp) || isPlaceholderOrExcludedStaffRecord(emp)) return;
        const em = String(emp?.email || '').trim().toLowerCase();
        if (!em || em === 'staff@mkadvocates.ug' || em.startsWith('firm_staff') || em.startsWith('firmstaff')) return;
        const empId = String(emp?.id || '').trim();
        const linkedUid = String(emp?.user_id || emp?.userId || '').trim();
        const isLinkedSystemUser = Boolean(
          emp?.has_user_account === true ||
            emp?.is_system_user === true ||
            /^[a-zA-Z0-9]{15}$/.test(linkedUid)
        );
        if (!isLinkedSystemUser) return;
        if (
          isRecentlyDeletedUser(empId, em) ||
          isRecentlyDeletedUser(linkedUid, em) ||
          isPersistedDeletedUser(db, empId, em) ||
          isPersistedDeletedUser(db, linkedUid, em)
        ) {
          return;
        }
        if (mergedByEmail.has(em)) return;

        const fullName = String(
          emp?.full_name ||
            emp?.name ||
            `${String(emp?.first_name || '').trim()} ${String(emp?.last_name || '').trim()}`.trim() ||
            em.split('@')[0]
        ).trim();
        const rawEmpTitle = sanitizeRoleValueServer(emp?.role_title);
        const rawEmpJobTitle = sanitizeRoleValueServer(emp?.job_title);
        const rawEmpRole = sanitizeRoleValueServer(emp?.role_id || emp?.role);
        const rMeta = resolveCanonicalRole(
          rawEmpRole,
          rawEmpTitle,
          undefined,
          em
        );
        const bMeta = resolveCanonicalBranch(
          emp?.branch_id || emp?.branchId,
          emp?.branch_name || emp?.branchName || emp?.branch
        );
        const empStatusLower = String(emp?.status || '').trim().toLowerCase();
        const empSuspended =
          emp?.is_active === false || empStatusLower === 'inactive' || empStatusLower === 'terminated';

        mergedByEmail.set(em, {
          id: linkedUid || empId,
          employee_id: empId || undefined,
          employeeId: empId || undefined,
          email: em,
          full_name: fullName,
          name: fullName,
          role: rMeta.role,
          role_id: rMeta.roleId,
          roleId: rMeta.roleId,
          role_title: rawEmpTitle || rMeta.roleTitle,
          roleTitle: rawEmpTitle || rMeta.roleTitle,
          ...(rawEmpJobTitle ? { job_title: rawEmpJobTitle, jobTitle: rawEmpJobTitle } : {}),
          branch_id: bMeta.id,
          branchId: bMeta.id,
          branch_name: bMeta.name,
          branchName: bMeta.name,
          is_super_admin: rMeta.isSuperAdmin,
          isSuperAdmin: rMeta.isSuperAdmin,
          is_branch_admin: rMeta.isBranchAdmin,
          isBranchAdmin: rMeta.isBranchAdmin,
          can_import_mortgages: Boolean(rMeta.isSuperAdmin || isExplicitMortgageImportEmail(em)),
          canImportMortgages: Boolean(rMeta.isSuperAdmin || isExplicitMortgageImportEmail(em)),
          is_suspended: empSuspended,
          isSuspended: empSuspended,
          status: empSuspended ? 'Inactive' : 'Active',
          is_active: !empSuspended,
          isActive: !empSuspended,
          is_employee: emp?.is_employee !== undefined ? Boolean(emp.is_employee) : true,
          has_user_account: true,
          is_system_user: true,
          is_level1_approver: Boolean(emp?.is_level1_approver ?? emp?.isLevel1Approver ?? (emp?.can_approve_leave === true && !emp?.is_level2_approver && !emp?.is_final_approver)),
          isLevel1Approver: Boolean(emp?.is_level1_approver ?? emp?.isLevel1Approver ?? (emp?.can_approve_leave === true && !emp?.is_level2_approver && !emp?.is_final_approver)),
          is_level2_approver: Boolean(emp?.is_level2_approver ?? emp?.isLevel2Approver ?? (emp?.can_approve_leave === true && !emp?.is_level1_approver && !emp?.is_final_approver)),
          isLevel2Approver: Boolean(emp?.is_level2_approver ?? emp?.isLevel2Approver ?? (emp?.can_approve_leave === true && !emp?.is_level1_approver && !emp?.is_final_approver)),
          is_final_approver: Boolean(emp?.is_final_approver ?? emp?.isFinalApprover ?? (emp?.can_approve_leave === true && !emp?.is_level1_approver && !emp?.is_level2_approver)),
          isFinalApprover: Boolean(emp?.is_final_approver ?? emp?.isFinalApprover ?? (emp?.can_approve_leave === true && !emp?.is_level1_approver && !emp?.is_level2_approver)),
          can_approve_leave: Boolean(
            emp?.can_approve_leave ??
              emp?.canApproveLeave ??
              (emp?.is_level1_approver || emp?.is_level2_approver || emp?.is_final_approver)
          ),
          canApproveLeave: Boolean(
            emp?.can_approve_leave ??
              emp?.canApproveLeave ??
              (emp?.is_level1_approver || emp?.is_level2_approver || emp?.is_final_approver)
          ),
          ...(emp?.approverFlagsUpdatedAt ? { approverFlagsUpdatedAt: String(emp.approverFlagsUpdatedAt) } : {}),
          date_of_birth:
            emp?.date_of_birth || emp?.birth_date || emp?.dob || emp?.birthday || undefined,
          updatedAt: emp?.updated || emp?.updated_at || undefined,
        });
      });
    }

    // Overlay PocketBase users records (preserving newer server db.users updates if PB omitted custom fields or had older timestamp)
    pbUsers.forEach((p: any) => {
      if (isExcludedDuplicateProfile(p)) return;
      const em = String(p.email || '').trim().toLowerCase();
      if (!em || em === 'staff@mkadvocates.ug') return;
      if (isRecentlyDeletedUser(p.id, em) || isPersistedDeletedUser(db, p.id, em)) return;
      // Deduplicate: if an earlier entry exists in mergedByEmail with the same user ID or employee_id under a different email, remove it
      const pidStr = String(p.id || '').trim();
      const pEmpIdStr = String(p.employee_id || p.employeeId || '').trim();
      if (pidStr || pEmpIdStr) {
        for (const [existingEm, existingRec] of mergedByEmail.entries()) {
          if (existingEm === em) continue;
          const exId = String(existingRec?.id || '').trim();
          const exEmpId = String(existingRec?.employee_id || existingRec?.employeeId || '').trim();
          if ((pidStr && exId === pidStr) || (pEmpIdStr && exEmpId === pEmpIdStr)) {
            mergedByEmail.delete(existingEm);
          }
        }
      }
      const prev = dbUsersByEmail.get(em) || (p.id ? dbUsersById.get(String(p.id)) : undefined) || {};
      const matchedEmp =
        (p.id ? empByUserId.get(String(p.id)) : undefined) ||
        (p.employee_id ? empById.get(String(p.employee_id)) : undefined) ||
        empByEmail.get(em);
      const rawPbRole = sanitizeRoleValueServer(p.role);
      const rawPbRoleId = sanitizeRoleValueServer(p.role_id);
      const rawPbRoleTitle = sanitizeRoleValueServer(p.role_title);
      const pbHasExplicitRole = isExplicitNonDefaultRoleServer(
        rawPbRole,
        rawPbRoleId,
        rawPbRoleTitle
      );
      const prevUpdatedMs = Date.parse(String(prev.updatedAt || prev.updated_at || '')) || 0;
      const pbUpdatedMs = Date.parse(String(p.updated || p.updated_at || '')) || 0;
      const empUpdatedMs = Date.parse(String(matchedEmp?.updated || matchedEmp?.updated_at || '')) || 0;
      const prevRoleIdClean = sanitizeRoleValueServer(prev.roleId || prev.role_id);
      const prevRoleClean = sanitizeRoleValueServer(prev.role);
      const prevRoleTitleClean = sanitizeRoleValueServer(prev.roleTitle || prev.role_title);
      const prevHasAnyRole = Boolean(prevRoleIdClean || prevRoleClean || prevRoleTitleClean);
      const prevHasExplicitRole = isExplicitNonDefaultRoleServer(
        prevRoleClean,
        prevRoleIdClean,
        prevRoleTitleClean
      );
      const empRoleIdClean = sanitizeRoleValueServer(matchedEmp?.role_id || matchedEmp?.role);
      const empRoleTitleClean = sanitizeRoleValueServer(matchedEmp?.role_title);
      const empHasExplicitRole = isExplicitNonDefaultRoleServer(
        matchedEmp?.role,
        matchedEmp?.role_id,
        matchedEmp?.role_title
      );
      const prevSuperAdminMs = Date.parse(String(prev.superAdminUpdatedAt || '')) || 0;
      const effectivePrevMs = Math.max(prevUpdatedMs, prevSuperAdminMs);
      // System access roles are owned by Super Admin (`users` / `db.users`); only fall back to `employees` when neither has an explicit role.
      const preferEmpRole = Boolean(
        matchedEmp &&
          empHasExplicitRole &&
          !pbHasExplicitRole &&
          !prevHasExplicitRole &&
          !(prevSuperAdminMs > 0 && prevHasAnyRole)
      );
      const preferDbUserRole = Boolean(
        !preferEmpRole &&
          prevHasAnyRole &&
          ((prevSuperAdminMs > 0 && prevSuperAdminMs >= pbUpdatedMs - 5000) ||
            (prevHasExplicitRole && (effectivePrevMs >= pbUpdatedMs - 5000 || !pbHasExplicitRole)) ||
            effectivePrevMs > pbUpdatedMs + 2000)
      );

      const effectiveRoleId = preferEmpRole
        ? (empRoleIdClean || rawPbRoleId || rawPbRole || prevRoleIdClean || prevRoleClean)
        : preferDbUserRole
        ? (prevRoleIdClean || prevRoleClean || rawPbRoleId || rawPbRole || empRoleIdClean)
        : (rawPbRoleId || (pbHasExplicitRole ? rawPbRole : (prevRoleIdClean || prevRoleClean || empRoleIdClean || rawPbRole)));
      const effectiveRoleTitle = preferEmpRole
        ? (empRoleTitleClean || rawPbRoleTitle || prevRoleTitleClean)
        : preferDbUserRole
        ? (prevRoleTitleClean || rawPbRoleTitle || empRoleTitleClean)
        : (rawPbRoleTitle || empRoleTitleClean || prevRoleTitleClean);
      const effectiveIsSuper = preferDbUserRole
        ? (prev.isSuperAdmin ?? prev.is_super_admin ?? p.is_super_admin)
        : (p.is_super_admin ?? prev.isSuperAdmin);
      const rMeta = resolveCanonicalRole(effectiveRoleId, effectiveRoleTitle, effectiveIsSuper, em);
      const preferDbBranch = Boolean(
        (prev.branchId || prev.branch_id) && effectivePrevMs >= pbUpdatedMs - 5000
      );
      const bMeta = preferDbBranch
        ? resolveCanonicalBranch(prev.branchId || prev.branch_id, prev.branchName || prev.branch_name || prev.branch)
        : resolveCanonicalBranch(p.branch_id || prev.branchId, p.branch_name || p.branchName || p.branch || prev.branchName || prev.branch_name);

      const matchedEmpStatusLower = String(matchedEmp?.status || '').trim().toLowerCase();
      const matchedEmpHasStatus = Boolean(
        matchedEmp &&
          (matchedEmp.is_active !== undefined ||
            matchedEmpStatusLower === 'inactive' ||
            matchedEmpStatusLower === 'terminated' ||
            matchedEmpStatusLower === 'active')
      );
      const matchedEmpDeactivated = Boolean(
        matchedEmp &&
          (matchedEmp.is_active === false ||
            matchedEmpStatusLower === 'inactive' ||
            matchedEmpStatusLower === 'terminated')
      );
      const preferDbSuspension = Boolean(
        (prev.isSuspended !== undefined || prev.is_suspended !== undefined) &&
          (effectivePrevMs >= Math.max(pbUpdatedMs, empUpdatedMs) - 5000 || p.is_suspended === undefined)
      );
      const preferEmpSuspension = Boolean(
        !preferDbSuspension &&
          matchedEmpHasStatus &&
          empUpdatedMs > pbUpdatedMs + 2000
      );
      const resolvedSuspended = preferDbSuspension
        ? Boolean(prev.isSuspended ?? prev.is_suspended)
        : preferEmpSuspension
        ? matchedEmpDeactivated
        : Boolean(
            p.is_suspended ??
              p.isSuspended ??
              (matchedEmpDeactivated ? true : undefined) ??
              prev.is_suspended ??
              prev.isSuspended ??
              false
          );
      const resolvedSuspendedReason = resolvedSuspended
        ? String(
            (preferDbSuspension ? prev.suspendedReason || prev.suspended_reason : p.suspended_reason || prev.suspendedReason || prev.suspended_reason) || ''
          )
        : '';

      const resolvedProfileDob =
        matchedEmp?.date_of_birth ||
        matchedEmp?.birth_date ||
        matchedEmp?.dob ||
        matchedEmp?.birthday ||
        p.date_of_birth ||
        p.birth_date ||
        p.dob ||
        p.birthday ||
        prev.date_of_birth ||
        prev.dateOfBirth ||
        prev.birth_date ||
        prev.dob ||
        prev.birthday ||
        null;

      const dbMirroredEmp = (Array.isArray((db as any).employees) ? (db as any).employees : []).find(
        (e: any) =>
          (p.id && (String(e?.user_id || '').trim() === String(p.id) || String(e?.id || '').trim() === String(p.id))) ||
          (em && String(e?.email || '').trim().toLowerCase() === em)
      );
      const mergedUserFlags = mergeApproverFlagsServer(
        mergeApproverFlagsServer(dbMirroredEmp, prev),
        mergeApproverFlagsServer(matchedEmp, p)
      );
      const resolvedL1 = Boolean(mergedUserFlags.is_level1_approver);
      const resolvedL2 = Boolean(mergedUserFlags.is_level2_approver);
      const resolvedFinal = Boolean(mergedUserFlags.is_final_approver);
      const resolvedCanApprove =
        mergedUserFlags.can_approve_leave !== undefined
          ? Boolean(mergedUserFlags.can_approve_leave)
          : Boolean(resolvedL1 || resolvedL2 || resolvedFinal);

      const resolvedProfileJobTitle = (() => {
        if (prevUpdatedMs > Math.max(pbUpdatedMs, empUpdatedMs) + 2000 && ('jobTitle' in prev || 'job_title' in prev)) {
          return sanitizeRoleValueServer(prev.jobTitle ?? prev.job_title);
        }
        if (empUpdatedMs > Math.max(pbUpdatedMs, prevUpdatedMs) + 2000 && matchedEmp && 'job_title' in matchedEmp) {
          return sanitizeRoleValueServer(matchedEmp.job_title);
        }
        return (
          sanitizeRoleValueServer(p.job_title) ||
          sanitizeRoleValueServer(matchedEmp?.job_title) ||
          sanitizeRoleValueServer(prev.jobTitle || prev.job_title)
        );
      })();
      const resolvedProfileDepartment =
        sanitizeDepartmentValueServer(matchedEmp?.department) ||
        sanitizeDepartmentValueServer(p.department) ||
        sanitizeDepartmentValueServer(prev.department);

      mergedByEmail.set(em, {
        ...prev,
        ...p,
        full_name: p.full_name || p.name || prev.full_name || prev.name,
        name: p.full_name || p.name || prev.name || prev.full_name,
        role: rMeta.role,
        role_id: rMeta.roleId,
        roleId: rMeta.roleId,
        role_title: effectiveRoleTitle || rMeta.roleTitle,
        roleTitle: effectiveRoleTitle || rMeta.roleTitle,
        ...(resolvedProfileJobTitle
          ? { job_title: resolvedProfileJobTitle, jobTitle: resolvedProfileJobTitle }
          : prevUpdatedMs > Math.max(pbUpdatedMs, empUpdatedMs) + 2000 && ('jobTitle' in prev || 'job_title' in prev)
          ? { job_title: '', jobTitle: '' }
          : {}),
        ...(resolvedProfileDepartment ? { department: resolvedProfileDepartment } : {}),
        branch_id: bMeta.id,
        branchId: bMeta.id,
        branch_name: bMeta.name,
        branchName: bMeta.name,
        is_super_admin: rMeta.isSuperAdmin,
        isSuperAdmin: rMeta.isSuperAdmin,
        is_branch_admin: preferDbUserRole && prev.isBranchAdmin !== undefined ? Boolean(prev.isBranchAdmin) : rMeta.isBranchAdmin,
        isBranchAdmin: preferDbUserRole && prev.isBranchAdmin !== undefined ? Boolean(prev.isBranchAdmin) : rMeta.isBranchAdmin,
        can_import_mortgages: Boolean(
          rMeta.isSuperAdmin || isExplicitMortgageImportEmail(em) || p.can_import_mortgages || prev.can_import_mortgages || prev.canImportMortgages
        ),
        canImportMortgages: Boolean(
          rMeta.isSuperAdmin || isExplicitMortgageImportEmail(em) || p.can_import_mortgages || prev.can_import_mortgages || prev.canImportMortgages
        ),
        is_suspended: resolvedSuspended,
        isSuspended: resolvedSuspended,
        status: resolvedSuspended ? 'Inactive' : 'Active',
        is_active: !resolvedSuspended,
        isActive: !resolvedSuspended,
        has_user_account: true,
        is_system_user: true,
        suspended_reason: resolvedSuspendedReason || undefined,
        suspendedReason: resolvedSuspendedReason || undefined,
        advocate_roll_no: p.advocate_roll_no || prev.advocate_roll_no || prev.advocateRollNo,
        is_level1_approver: resolvedL1,
        isLevel1Approver: resolvedL1,
        is_level2_approver: resolvedL2,
        isLevel2Approver: resolvedL2,
        is_final_approver: resolvedFinal,
        isFinalApprover: resolvedFinal,
        can_approve_leave: resolvedCanApprove,
        canApproveLeave: resolvedCanApprove,
        ...(mergedUserFlags.approverFlagsUpdatedAt
          ? { approverFlagsUpdatedAt: mergedUserFlags.approverFlagsUpdatedAt }
          : {}),
        ...(resolvedProfileDob ? { date_of_birth: resolvedProfileDob, dateOfBirth: resolvedProfileDob } : {}),
        ...(prev.superAdminUpdatedAt ? { superAdminUpdatedAt: String(prev.superAdminUpdatedAt) } : {}),
        updatedAt:
          effectivePrevMs > pbUpdatedMs
            ? new Date(effectivePrevMs).toISOString()
            : (p.updated || p.updated_at || prev.updatedAt),
        ...(effectivePrevMs > pbUpdatedMs ? { updated: new Date(effectivePrevMs).toISOString() } : {}),
      });
    });

    const deletedEmails = Array.from(
      new Set(
        (db.deletedUsers || [])
          .map((d: any) => String(d?.email || '').trim().toLowerCase())
          .filter((em: string) => em && em !== 'infosightug@gmail.com')
      )
    );
    const deletedIds = Array.from(
      new Set(
        (db.deletedUsers || [])
          .map((d: any) => String(d?.id || '').trim())
          .filter((id: string) => id && id !== 'user-admin')
      )
    );

    return res.json({
      success: true,
      authoritative: isAuthoritativePbList,
      authMode,
      pbUsersOk: pbUsersResult.ok,
      pbEmployeesOk: pbEmployeesResult.ok,
      source: isAuthoritativePbList
        ? 'pocketbase_authoritative'
        : pbUsersResult.ok || pbEmployeesResult.ok
        ? 'pocketbase_merged'
        : 'server_mirror',
      deletedEmails,
      deletedIds,
      data: Array.from(mergedByEmail.values()).map(sanitizeUserRecordForClient),
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      authoritative: false,
      error: err?.message || 'Failed to load staff profiles.',
    });
  }
});

let serverEmployeeUpsertTail: Promise<void> = Promise.resolve();
async function withServerEmployeeUpsertLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = serverEmployeeUpsertTail;
  let release!: () => void;
  serverEmployeeUpsertTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
  }
}

let hrSyncUsersInFlight: Promise<{
  status: number;
  body: Record<string, any>;
}> | null = null;

// Sync PocketBase firm users into the HR module 'employees' collection (canonical user_id-first, then normalized email)
app.post('/api/hr/sync-users', async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedSession = bearerToken ? await pbVerifyUserSession(bearerToken) : null;
    const verifiedPbActor = verifiedSession?.record || null;
    if (!verifiedPbActor) {
      return res.status(401).json({
        success: false,
        source: 'pocketbase',
        totalFetched: 0,
        upsertedCount: 0,
        employees: [],
        error: 'Authentication required to sync HR user records.',
      });
    }

    const actorRole = resolveCanonicalRole(
      verifiedPbActor.role_id || verifiedPbActor.role,
      verifiedPbActor.role_title,
      verifiedPbActor.is_super_admin,
      verifiedPbActor.email
    );
    const actorRoleNorm = String(actorRole.role || '').toLowerCase();
    const actorTitleNorm = String(verifiedPbActor.role_title || actorRole.roleTitle || '').toLowerCase();
    const canSyncUsers = Boolean(
      actorRole.isSuperAdmin ||
        actorRoleNorm === 'managing_partner' ||
        actorRoleNorm === 'partner' ||
        actorRoleNorm === 'administration_finance' ||
        actorRoleNorm === 'finance_admin' ||
        actorRoleNorm === 'admin_finance_assistant' ||
        actorRoleNorm === 'finance_assistant' ||
        actorTitleNorm.includes('finance') ||
        actorTitleNorm.includes('managing partner') ||
        actorTitleNorm.includes('hr')
    );
    if (!canSyncUsers) {
      return res.status(403).json({
        success: false,
        source: 'pocketbase',
        totalFetched: 0,
        upsertedCount: 0,
        employees: [],
        error: 'Not authorized to sync HR employee directory records.',
      });
    }

    if (hrSyncUsersInFlight) {
      const shared = await hrSyncUsersInFlight;
      return res.status(shared.status).json(shared.body);
    }

    const forwardedUserToken = verifiedSession!.token;
    hrSyncUsersInFlight = withServerEmployeeUpsertLock(async () => {
      const suToken = await getPbSuperuserToken();
      const effectiveToken = suToken || forwardedUserToken;
      const authMode = suToken ? 'superuser' : 'forwarded_user';
      const db = readDatabase();
      const pbUsers = await pbListCollection<any>('users', effectiveToken);
      const pbEmployeesRes = await pbListCollectionWithMeta<any>('employees', effectiveToken);
      if (!pbEmployeesRes.ok) {
        return {
          status: pbEmployeesRes.status >= 400 && pbEmployeesRes.status < 600 ? pbEmployeesRes.status : 502,
          body: {
            success: false,
            source: 'pocketbase',
            authMode,
            pbStatus: pbEmployeesRes.status,
            totalFetched: 0,
            upsertedCount: 0,
            employees: [],
            error: `Could not verify existing employees before sync (HTTP ${pbEmployeesRes.status || 'ERR'}).`,
          },
        };
      }
      const pbEmployees = pbEmployeesRes.items;

      const candidateUsers = pbUsers.length > 0 ? pbUsers : db.users || [];
      const isPbId = (val: string) => /^[a-zA-Z0-9]{15}$/.test(val);
      const sortedPbEmployees = [...pbEmployees].sort((a: any, b: any) => {
        const aLinked = isPbId(String(a?.user_id || a?.userId || '').trim()) ? 1 : 0;
        const bLinked = isPbId(String(b?.user_id || b?.userId || '').trim()) ? 1 : 0;
        if (bLinked !== aLinked) return bLinked - aLinked;
        const aMs = Date.parse(String(a?.updated || a?.updated_at || '')) || 0;
        const bMs = Date.parse(String(b?.updated || b?.updated_at || '')) || 0;
        return bMs - aMs;
      });

      const empById = new Map<string, any>();
      const empByUserId = new Map<string, any>();
      const empByEmail = new Map<string, any>();
      sortedPbEmployees.forEach((e: any) => {
        const eid = String(e?.id || '').trim();
        const uid = String(e?.user_id || e?.userId || '').trim();
        const em = String(e?.email || '').trim().toLowerCase();
        if (eid && !empById.has(eid)) empById.set(eid, e);
        if (uid && !empByUserId.has(uid)) empByUserId.set(uid, e);
        if (em && !empByEmail.has(em)) empByEmail.set(em, e);
      });

      let upsertedCount = 0;
      for (const u of candidateUsers) {
        const uid = String(u?.id || '').trim();
        const validUid = isPbId(uid) ? uid : null;
        const empIdHint = String(u?.employee_id || u?.employeeId || '').trim();
        const email = String(u?.email || '').trim().toLowerCase();
        const rawName = String(u?.full_name || u?.name || '').trim();
        const rawNameNorm = rawName.toLowerCase().replace(/\s+/g, ' ');
        if (
          (!email && !validUid) ||
          isPersistedDeletedUser(db, uid, email) ||
          isRecentlyDeletedUser(uid, email) ||
          uid === 'user-admin-ftp' ||
          uid === 'user-clerk-ftp' ||
          email === 'staff@mkadvocates.ug' ||
          email === 'sarah.namatovu@mkadvocates.ug' ||
          email === 'admin.fortportal@mkadvocates.ug' ||
          email === 'clerk.fortportal@mkadvocates.ug' ||
          email === 'liliankobusingye@mkadvocates.ug' ||
          rawNameNorm === 'firm staff' ||
          rawNameNorm === 'firm_staff' ||
          rawNameNorm === 'adv. sarah namatovu' ||
          rawNameNorm === 'sarah namatovu' ||
          rawNameNorm === 'joanita akello' ||
          rawNameNorm === 'ivan sserunjogi' ||
          rawNameNorm === 'lilian kobusingye'
        ) {
          continue;
        }

        const existingEmp =
          (empIdHint && isPbId(empIdHint) ? empById.get(empIdHint) : undefined) ||
          (validUid ? empByUserId.get(validUid) : undefined) ||
          (email ? empByEmail.get(email) : undefined);

        const emailUser = email.split('@')[0] || '';
        const resolvedFullName = rawName || emailUser || 'Staff Member';
        const parts = resolvedFullName.split(/\s+/).filter(Boolean);
        const userDob = u?.date_of_birth || u?.birth_date || u?.dateOfBirth || null;
        const userPhone = u?.phone ? String(u.phone).trim() : null;

        const uRoleIdRaw = sanitizeRoleValueServer(u?.role_id || u?.roleId || u?.role);
        const uRoleTitleRaw = sanitizeRoleValueServer(u?.role_title || u?.roleTitle || u?.job_title || u?.jobTitle);
        const uRoleMeta = resolveCanonicalRole(
          uRoleIdRaw,
          uRoleTitleRaw,
          u?.is_super_admin ?? u?.isSuperAdmin,
          email
        );
        const uBranchMeta = resolveCanonicalBranch(
          u?.branch_id || u?.branchId,
          u?.branch_name || u?.branchName || u?.branch
        );
        const userHasExplicitRole = Boolean(
          sanitizeRoleValueServer(u?.role_id || u?.roleId) ||
            (uRoleIdRaw &&
              uRoleIdRaw.toLowerCase() !== 'lawyer' &&
              uRoleIdRaw.toLowerCase() !== 'staff' &&
              uRoleIdRaw.toLowerCase() !== 'user') ||
            uRoleTitleRaw
        );
        const uUpdatedMs = Date.parse(String(u?.updated || u?.updated_at || u?.updatedAt || '')) || 0;

        if (existingEmp?.id) {
          const empRoleIdRaw = sanitizeRoleValueServer(existingEmp.role_id || existingEmp.role);
          const empRoleTitleRaw = sanitizeRoleValueServer(
            existingEmp.role_title || existingEmp.roleTitle || existingEmp.job_title || existingEmp.jobTitle
          );
          const empRoleMeta = resolveCanonicalRole(empRoleIdRaw, empRoleTitleRaw, undefined, email);
          const empHasExplicitRole = Boolean(
            sanitizeRoleValueServer(existingEmp.role_id) ||
              (empRoleIdRaw &&
                empRoleIdRaw.toLowerCase() !== 'lawyer' &&
                empRoleIdRaw.toLowerCase() !== 'staff' &&
                empRoleIdRaw.toLowerCase() !== 'user') ||
              empRoleTitleRaw
          );
          const empUpdatedMs = Date.parse(String(existingEmp.updated || existingEmp.updated_at || '')) || 0;
          const preferEmpRole = Boolean(
            empHasExplicitRole && !userHasExplicitRole
          );
          const preferEmpTitle = Boolean(
            empRoleTitleRaw && (preferEmpRole || (empUpdatedMs > 0 && empUpdatedMs > uUpdatedMs + 2000))
          );
          const alignedRoleMeta = preferEmpRole ? empRoleMeta : uRoleMeta;
          const alignedRoleTitle = preferEmpTitle
            ? empRoleTitleRaw
            : alignedRoleMeta.roleTitle;

          const patch: Record<string, any> = {};
          if (validUid && String(existingEmp.user_id || '').trim() !== validUid) {
            patch.user_id = validUid;
          }
          if (email && String(existingEmp.email || '').trim().toLowerCase() !== email) {
            patch.email = email;
          }
          const wasNonSystem = !existingEmp.has_user_account && !existingEmp.is_system_user;
          if (!existingEmp.has_user_account) patch.has_user_account = true;
          if (!existingEmp.is_system_user) patch.is_system_user = true;
          if (existingEmp.is_employee === false) patch.is_employee = true;
          if (wasNonSystem) {
            const derivedUserStatus = u?.is_suspended || u?.isSuspended ? 'Inactive' : 'Active';
            patch.status = derivedUserStatus;
            patch.is_active = derivedUserStatus !== 'Inactive';
          } else {
            const empStatusLower = String(existingEmp.status || '').trim().toLowerCase();
            if (existingEmp.is_active === false && empStatusLower === 'active') {
              patch.status = 'Inactive';
            } else if (existingEmp.is_active === undefined) {
              patch.is_active = empStatusLower !== 'inactive' && empStatusLower !== 'terminated';
            }
          }
          if (
            String(existingEmp.role || '').trim() !== alignedRoleMeta.role ||
            String(existingEmp.role_id || '').trim() !== alignedRoleMeta.roleId ||
            sanitizeRoleValueServer(existingEmp.role_title) !== alignedRoleTitle
          ) {
            patch.role = alignedRoleMeta.role;
            patch.role_id = alignedRoleMeta.roleId;
            patch.role_title = alignedRoleTitle;
          }
          if (!String(existingEmp.phone_number || '').trim() && userPhone) {
            patch.phone_number = userPhone;
          }
          if (!existingEmp.date_of_birth && userDob) {
            patch.date_of_birth = userDob;
          }
          if (Object.keys(patch).length > 0) {
            const updated = await pbWriteEmployeeWithFieldPruning(
              'PATCH',
              `/api/collections/employees/records/${encodeURIComponent(existingEmp.id)}`,
              effectiveToken,
              patch
            );
            if (updated.ok) upsertedCount += 1;
          }

          // Reverse-align linked users record when employees holds a newer explicit title or role
          if (
            validUid &&
            email !== 'infosightug@gmail.com' &&
            ((preferEmpRole && !empRoleMeta.isSuperAdmin && !uRoleMeta.isSuperAdmin && (uRoleMeta.roleId !== empRoleMeta.roleId || uRoleTitleRaw !== alignedRoleTitle)) ||
              (preferEmpTitle && uRoleTitleRaw !== alignedRoleTitle))
          ) {
            await pbPatchUserWithFallback(validUid, effectiveToken, {
              ...(preferEmpRole && !empRoleMeta.isSuperAdmin && !uRoleMeta.isSuperAdmin
                ? {
                    role: empRoleMeta.role,
                    role_id: empRoleMeta.roleId,
                    is_branch_admin: Boolean(empRoleMeta.isBranchAdmin),
                  }
                : {}),
              role_title: alignedRoleTitle,
            }).catch(() => null);
          }

          empById.set(String(existingEmp.id), { ...existingEmp, ...patch });
          if (validUid) empByUserId.set(validUid, { ...existingEmp, ...patch });
          if (email) empByEmail.set(email, { ...existingEmp, ...patch });
          continue;
        }

        const created = await pbWriteEmployeeWithFieldPruning(
          'POST',
          '/api/collections/employees/records',
          effectiveToken,
          {
            full_name: resolvedFullName,
            first_name: parts[0] || emailUser || '',
            last_name: parts.slice(1).join(' ') || '',
            email: email || null,
            phone_number: userPhone,
            ...(userDob ? { date_of_birth: userDob } : {}),
            role: uRoleMeta.role,
            role_id: uRoleMeta.roleId,
            role_title: uRoleMeta.roleTitle,
            branch_id: uBranchMeta.id,
            branch_name: uBranchMeta.name,
            status: u?.is_suspended || u?.isSuspended ? 'Inactive' : 'Active',
            is_active: !(u?.is_suspended || u?.isSuspended),
            ...(validUid ? { user_id: validUid } : {}),
            is_employee: true,
            has_user_account: true,
            is_system_user: true,
          }
        );
        if (created.ok && created.data?.id) {
          upsertedCount += 1;
          empById.set(String(created.data.id), created.data);
          if (validUid) empByUserId.set(validUid, created.data);
          if (email) empByEmail.set(email, created.data);
        }
      }

      const refreshed = (await pbListCollection<any>('employees', effectiveToken)).sort(
        (a: any, b: any) => String(a?.first_name || '').localeCompare(String(b?.first_name || ''))
      );
      if (pbUsers.length > 0) {
        upsertMirroredUsersToDb(pbUsers);
      }
      if (refreshed.length > 0) {
        upsertMirroredEmployeesToDb(refreshed, { pruneMissing: Boolean(suToken) });
      }
      return {
        status: 200,
        body: {
          success: true,
          source: pbUsers.length > 0 ? 'pocketbase' : 'central_db',
          authMode,
          totalFetched: candidateUsers.length,
          upsertedCount,
          employees: refreshed,
          error: null,
        },
      };
    }).finally(() => {
      hrSyncUsersInFlight = null;
    });

    const result = await hrSyncUsersInFlight;
    return res.status(result.status).json(result.body);
  } catch (err: any) {
    console.error('[HR Sync] Error syncing firm users:', err);
    return res.status(500).json({
      success: false,
      source: 'pocketbase',
      totalFetched: 0,
      upsertedCount: 0,
      employees: [],
      error: err?.message || 'Failed to sync firm users.',
    });
  }
});

// Shared backend persistence endpoint for Employee Directory create/update & cross-computer sync
app.get('/api/hr/employees', async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedSession = bearerToken ? await pbVerifyUserSession(bearerToken) : null;
    const verifiedPbActor = verifiedSession?.record || null;
    if (!verifiedPbActor) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to read Employee Directory records.',
      });
    }

    const actorRole = resolveCanonicalRole(
      verifiedPbActor.role_id || verifiedPbActor.role,
      verifiedPbActor.role_title,
      verifiedPbActor.is_super_admin,
      verifiedPbActor.email
    );
    const actorRoleNorm = String(actorRole.role || '').toLowerCase();
    const actorTitleNorm = String(verifiedPbActor.role_title || actorRole.roleTitle || '').toLowerCase();
    const canReadDirectory = Boolean(
      actorRole.isSuperAdmin ||
        actorRoleNorm === 'managing_partner' ||
        actorRoleNorm === 'partner' ||
        actorRoleNorm === 'administration_finance' ||
        actorRoleNorm === 'finance_admin' ||
        actorRoleNorm === 'admin_finance_assistant' ||
        actorRoleNorm === 'finance_assistant' ||
        actorRoleNorm === 'branch_admin' ||
        actorRoleNorm === 'office_admin' ||
        actorTitleNorm.includes('finance') ||
        actorTitleNorm.includes('managing partner') ||
        actorTitleNorm.includes('hr') ||
        verifiedPbActor.id
    );
    if (!canReadDirectory) {
      return res.status(403).json({
        success: false,
        error: 'Not authorized to read Employee Directory records.',
      });
    }

    const suToken = await getPbSuperuserToken();
    const effectiveToken = suToken || verifiedSession!.token;
    const authMode = suToken ? 'superuser' : 'forwarded_user';
    const pbEmployeesRes = await pbListCollectionWithMeta<any>('employees', effectiveToken);
    const pbEmployees = pbEmployeesRes.items;
    const isAuthoritativePbEmployees = Boolean(
      pbEmployeesRes.ok &&
        (suToken || (actorRole.isSuperAdmin && pbEmployees.length > 1))
    );
    if (pbEmployeesRes.ok && pbEmployees.length > 0) {
      upsertMirroredEmployeesToDb(pbEmployees, {
        pruneMissing: isAuthoritativePbEmployees,
      });
    }
    const db = readDatabase();
    const mirroredEmployees: any[] = Array.isArray((db as any).employees) ? (db as any).employees : [];
    if (!pbEmployeesRes.ok && mirroredEmployees.length === 0) {
      return res.status(pbEmployeesRes.status >= 400 && pbEmployeesRes.status < 600 ? pbEmployeesRes.status : 502).json({
        success: false,
        data: [],
        authoritative: false,
        authMode,
        pbOk: false,
        pbStatus: pbEmployeesRes.status,
        error: 'Unable to fetch Employee Directory records from the server.',
      });
    }

    // Merge live PocketBase records with server-mirrored employees (preferring live PB records on conflict)
    // so authorized staff (e.g., Janet on another device) always see the full synced HR directory
    // even when PocketBase `employees` listRule restricts non-super-admin tokens and no PB admin env is set.
    const mergedByKey = new Map<string, any>();
    const keyByUserId = new Map<string, string>();
    const keyByEmail = new Map<string, string>();

    const isAllowedEmployee = (emp: any): boolean => {
      if (!emp || typeof emp !== 'object') return false;
      if (isPlaceholderOrExcludedStaffRecord(emp)) return false;
      const em = String(emp.email || '').trim().toLowerCase();
      const empId = String(emp.id || '').trim();
      const uid = String(emp.user_id || '').trim();
      if (
        isRecentlyDeletedUser(empId, em) ||
        isPersistedDeletedUser(db, empId, em) ||
        (uid && (isRecentlyDeletedUser(uid, em) || isPersistedDeletedUser(db, uid, em)))
      ) {
        return false;
      }
      return true;
    };

    const dbUsersList: any[] = Array.isArray(db.users) ? db.users : [];
    const dbUserById = new Map<string, any>();
    const dbUserByEmail = new Map<string, any>();
    dbUsersList.forEach((u: any) => {
      const uid = String(u?.id || '').trim();
      const em = String(u?.email || '').trim().toLowerCase();
      if (uid) dbUserById.set(uid, u);
      if (em) dbUserByEmail.set(em, u);
    });

    const mergeEmpRecord = (emp: any, preferIncoming: boolean) => {
      if (!isAllowedEmployee(emp)) return;
      const empId = String(emp.id || '').trim();
      const uid = String(emp.user_id || '').trim();
      const em = String(emp.email || '').trim().toLowerCase();
      const existingKey =
        (empId && mergedByKey.has(empId) ? empId : '') ||
        (uid && keyByUserId.get(uid)) ||
        (em && keyByEmail.get(em)) ||
        '';
      const targetKey = existingKey || empId || uid || em;
      if (!targetKey) return;
      const prev = mergedByKey.get(targetKey);
      const prevUpdatedMs =
        Date.parse(String(prev?.updated || prev?.updated_at || prev?.updatedAt || '')) || 0;
      const incomingUpdatedMs =
        Date.parse(String(emp?.updated || emp?.updated_at || emp?.updatedAt || '')) || 0;
      const effectivePreferIncoming = Boolean(
        preferIncoming && !(prev && prevUpdatedMs > incomingUpdatedMs + 2000)
      );
      const baseNext = prev
        ? effectivePreferIncoming
          ? { ...prev, ...emp }
          : { ...emp, ...prev }
        : { ...emp };
      const pickCleanRoleField = (primary: any, secondary: any) => {
        const a = sanitizeRoleValueServer(primary);
        if (a) return a;
        return sanitizeRoleValueServer(secondary);
      };
      if (prev) {
        const primaryObj = effectivePreferIncoming ? emp : prev;
        const secondaryObj = effectivePreferIncoming ? prev : emp;
        const rVal = pickCleanRoleField(primaryObj.role, secondaryObj.role);
        const rId = pickCleanRoleField(primaryObj.role_id, secondaryObj.role_id);
        const rTitle = pickCleanRoleField(
          primaryObj.role_title ?? primaryObj.roleTitle ?? primaryObj.job_title ?? primaryObj.title ?? primaryObj.position,
          secondaryObj.role_title ?? secondaryObj.roleTitle ?? secondaryObj.job_title ?? secondaryObj.title ?? secondaryObj.position
        );
        const deptClean =
          sanitizeDepartmentValueServer(primaryObj.department) ||
          sanitizeDepartmentValueServer(secondaryObj.department);
        const pickNonBlank = (a: any, b: any) => {
          const av = typeof a === 'string' ? a.trim() : a;
          if (av !== undefined && av !== null && av !== '') return a;
          const bv = typeof b === 'string' ? b.trim() : b;
          return bv !== undefined && bv !== null && bv !== '' ? b : undefined;
        };
        const bId = pickNonBlank(primaryObj.branch_id, secondaryObj.branch_id);
        const bName =
          pickNonBlank(primaryObj.branch_name, secondaryObj.branch_name) ??
          pickNonBlank(primaryObj.branchName, secondaryObj.branchName) ??
          pickNonBlank(primaryObj.branch, secondaryObj.branch);
        if (bId !== undefined) baseNext.branch_id = bId;
        if (bName !== undefined) baseNext.branch_name = bName;
        if (rVal) baseNext.role = rVal;
        else delete baseNext.role;
        if (rId) baseNext.role_id = rId;
        else delete baseNext.role_id;
        if (rTitle) {
          baseNext.role_title = rTitle;
          baseNext.job_title = rTitle;
        } else {
          delete baseNext.role_title;
          delete baseNext.job_title;
        }
        if (deptClean) baseNext.department = deptClean;
        else delete baseNext.department;
        if (!effectivePreferIncoming && (prev.updated || prev.updated_at)) {
          baseNext.updated = prev.updated || prev.updated_at;
        }
      }
      const preservedFlags = effectivePreferIncoming
        ? mergeApproverFlagsServer(prev, emp)
        : mergeApproverFlagsServer(emp, prev);
      const linkedDbUser =
        (uid ? dbUserById.get(uid) : undefined) ||
        (empId ? dbUserById.get(empId) : undefined) ||
        (em ? dbUserByEmail.get(em) : undefined);
      const crossHydratedFlags = linkedDbUser
        ? mergeApproverFlagsServer(
            { ...baseNext, ...preservedFlags },
            linkedDbUser
          )
        : preservedFlags;
      const next: Record<string, any> = {
        ...baseNext,
        ...crossHydratedFlags,
      };
      // Align assigned role between employee record and linked dbUser using timestamps + explicit role check
      const empUpdatedMs = Date.parse(String(next.updated || next.updated_at || '')) || 0;
      const userUpdatedMs = Date.parse(String(linkedDbUser?.updatedAt || linkedDbUser?.updated_at || '')) || 0;
      const userSuperAdminMs = Date.parse(String(linkedDbUser?.superAdminUpdatedAt || '')) || 0;
      const effectiveUserMs = Math.max(userUpdatedMs, userSuperAdminMs);
      const empRoleIdClean = sanitizeRoleValueServer(next.role_id || next.role);
      const empRoleTitleClean = sanitizeRoleValueServer(
        next.role_title || next.roleTitle || next.job_title || next.title || next.position
      );
      const empHasExplicitRole = isExplicitNonDefaultRoleServer(
        next.role,
        next.role_id,
        empRoleTitleClean
      );
      const userRoleIdClean = sanitizeRoleValueServer(linkedDbUser?.roleId || linkedDbUser?.role_id || linkedDbUser?.role);
      const userRoleTitleClean = sanitizeRoleValueServer(
        linkedDbUser?.roleTitle || linkedDbUser?.role_title || linkedDbUser?.jobTitle || linkedDbUser?.job_title
      );
      const userHasAnyRole = Boolean(userRoleIdClean || userRoleTitleClean);
      const userHasExplicitRole = isExplicitNonDefaultRoleServer(
        linkedDbUser?.role,
        linkedDbUser?.roleId || linkedDbUser?.role_id,
        userRoleTitleClean
      );
      const userHasSuperAdminOverride = Boolean(
        linkedDbUser && userSuperAdminMs > 0 && userSuperAdminMs >= empUpdatedMs - 5000
      );
      const preferUserRole = Boolean(
        linkedDbUser &&
          userHasAnyRole &&
          (userHasSuperAdminOverride ||
            (userHasExplicitRole && (effectiveUserMs >= empUpdatedMs - 5000 || !empHasExplicitRole)) ||
            effectiveUserMs > empUpdatedMs + 2000)
      );
      const empHasNewerTitle = Boolean(
        empRoleTitleClean &&
          !userHasSuperAdminOverride &&
          empUpdatedMs > 0 &&
          empUpdatedMs > effectiveUserMs + 2000
      );
      if (preferUserRole) {
        const uMeta = resolveCanonicalRole(userRoleIdClean, userRoleTitleClean, linkedDbUser?.isSuperAdmin, em);
        next.role = uMeta.role;
        next.role_id = uMeta.roleId;
        next.role_title = empHasNewerTitle
          ? empRoleTitleClean
          : (userRoleTitleClean || uMeta.roleTitle);
      } else if (empHasExplicitRole) {
        const eMeta = resolveCanonicalRole(empRoleIdClean, empRoleTitleClean, undefined, em);
        next.role = eMeta.role;
        next.role_id = eMeta.roleId;
        next.role_title = empRoleTitleClean || eMeta.roleTitle;
      } else if (empRoleTitleClean) {
        next.role_title = empRoleTitleClean;
      } else {
        if (isPlaceholderRoleValueServer(next.role_title)) delete next.role_title;
      }
      if (next.role_title && !isPlaceholderRoleValueServer(next.role_title)) {
        next.job_title = next.role_title;
      } else {
        delete next.job_title;
      }
      if (!sanitizeDepartmentValueServer(next.department)) delete next.department;
      const isLinkedSystemUser = Boolean(
        next.has_user_account === true ||
          next.is_system_user === true ||
          /^[a-zA-Z0-9]{15}$/.test(String(next.user_id || '').trim()) ||
          linkedDbUser
      );
      if (!isLinkedSystemUser) {
        next.has_user_account = false;
        next.is_system_user = false;
        next.status = 'Inactive';
        next.is_active = false;
      } else {
        next.has_user_account = true;
        next.is_system_user = true;
        const dbUserSuspended =
          linkedDbUser && (linkedDbUser.isSuspended !== undefined || linkedDbUser.is_suspended !== undefined)
            ? Boolean(linkedDbUser.isSuspended ?? linkedDbUser.is_suspended)
            : undefined;
        const nextStatusLower = String(next.status || '').trim().toLowerCase();
        if (dbUserSuspended !== undefined && userUpdatedMs > empUpdatedMs + 2000) {
          next.is_active = !dbUserSuspended;
          next.status = dbUserSuspended ? 'Inactive' : 'Active';
        } else if (next.is_active === false) {
          next.is_active = false;
          next.status = nextStatusLower === 'terminated' ? 'Terminated' : 'Inactive';
        } else if (nextStatusLower === 'inactive' || nextStatusLower === 'terminated') {
          if (next.is_active === true && nextStatusLower === 'inactive' && !dbUserSuspended) {
            next.is_active = true;
            next.status = 'Active';
          } else {
            next.is_active = false;
            next.status = nextStatusLower === 'terminated' ? 'Terminated' : 'Inactive';
          }
        } else {
          next.is_active = next.is_active !== undefined ? Boolean(next.is_active) : true;
          if (!String(next.status || '').trim()) {
            next.status = 'Active';
          }
        }
      }
      mergedByKey.set(targetKey, next);
      if (uid) keyByUserId.set(uid, targetKey);
      if (em) keyByEmail.set(em, targetKey);
    };

    mirroredEmployees.forEach((emp) => mergeEmpRecord(emp, false));
    (pbEmployees || []).forEach((emp) => mergeEmpRecord(emp, true));

    const filtered = Array.from(mergedByKey.values());
    const empDeletedEmails = Array.from(
      new Set(
        (db.deletedUsers || [])
          .map((d: any) => String(d?.email || '').trim().toLowerCase())
          .filter((em: string) => em && em !== 'infosightug@gmail.com')
      )
    );
    const empDeletedIds = Array.from(
      new Set(
        (db.deletedUsers || [])
          .map((d: any) => String(d?.id || '').trim())
          .filter((id: string) => id && id !== 'user-admin')
      )
    );

    return res.json({
      success: true,
      data: filtered,
      authoritative: isAuthoritativePbEmployees,
      authMode,
      pbOk: pbEmployeesRes.ok,
      pbStatus: pbEmployeesRes.status,
      deletedEmails: empDeletedEmails,
      deletedIds: empDeletedIds,
      source: isAuthoritativePbEmployees
        ? 'pocketbase_authoritative'
        : pbEmployeesRes.ok
        ? 'pocketbase_merged'
        : 'server_mirror',
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to read Employee Directory records.',
    });
  }
});

// Authenticated backend proxy for reading PocketBase `leave_requests` across sessions
app.get('/api/hr/leave-requests', async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedSession = bearerToken ? await pbVerifyUserSession(bearerToken) : null;
    const verifiedPbActor = verifiedSession?.record || null;
    if (!verifiedPbActor) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to read leave requests.',
      });
    }

    const dbSnapshot = readDatabase();
    const verifiedEmail = String(verifiedPbActor.email || '').trim().toLowerCase();
    const verifiedId = String(verifiedPbActor.id || '').trim();
    const matchedDbUser: any = (dbSnapshot.users || []).find(
      (u: any) =>
        (verifiedId && String(u?.id || '').trim() === verifiedId) ||
        (verifiedEmail && String(u?.email || '').trim().toLowerCase() === verifiedEmail)
    );
    const matchedDbEmployee = (Array.isArray((dbSnapshot as any).employees)
      ? (dbSnapshot as any).employees
      : []
    ).find(
      (e: any) =>
        (verifiedId && String(e?.user_id || e?.id || '').trim() === verifiedId) ||
        (verifiedEmail && String(e?.email || '').trim().toLowerCase() === verifiedEmail)
    );

    const actorRole = resolveCanonicalRole(
      verifiedPbActor.role_id ||
        verifiedPbActor.role ||
        matchedDbUser?.roleId ||
        matchedDbUser?.role,
      verifiedPbActor.role_title ||
        matchedDbUser?.roleTitle ||
        matchedDbEmployee?.job_title,
      verifiedPbActor.is_super_admin ?? matchedDbUser?.isSuperAdmin,
      verifiedEmail
    );
    const actorRoleNorm = String(actorRole.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    const actorRawRoleNorm = String(
      verifiedPbActor.role || matchedDbUser?.role || ''
    )
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    const actorRoleIdNorm = String(
      verifiedPbActor.role_id || matchedDbUser?.roleId || actorRole.roleId || ''
    )
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    const actorTitleNorm = [
      verifiedPbActor.role_title,
      verifiedPbActor.job_title,
      actorRole.roleTitle,
      matchedDbUser?.roleTitle,
      matchedDbEmployee?.job_title,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    const actorNameNorm = String(
      verifiedPbActor.full_name ||
        verifiedPbActor.name ||
        matchedDbUser?.name ||
        matchedDbEmployee?.full_name ||
        ''
    )
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');

    const isNamedFirmLeaveViewer = Boolean(
      verifiedEmail === 'barbaranyangoma@mkadvocates.ug' ||
        verifiedEmail === 'janetkemigisa@mkadvocates.ug' ||
        verifiedEmail === 'charlesmuhumuza@mkadvocates.ug' ||
        verifiedEmail === 'infosightug@gmail.com' ||
        actorNameNorm === 'barbara nyangoma' ||
        actorNameNorm === 'janet kemigisa' ||
        actorNameNorm === 'charles muhumuza'
    );

    const broadRoleCodes = new Set([
      'super_admin',
      'role_super_admin',
      'managing_partner',
      'role_managing_partner',
      'partner',
      'role_partner',
      'hr_manager',
      'role_hr_manager',
      'hr_admin',
      'role_hr_admin',
      'human_resources',
      'human_resource',
      'people_ops',
      'administration_finance',
      'role_administration_finance',
      'finance_admin',
      'role_finance_admin',
      'finance_administration',
      'role_finance_administration',
      'admin_finance_assistant',
      'role_admin_finance_assistant',
      'finance_assistant',
      'role_finance_assistant',
      'branch_admin',
      'office_admin',
      'firm_admin',
      'executive',
      'role_executive',
      'team_lead',
    ]);

    let isBroadLeaveViewer = Boolean(
      actorRole.isSuperAdmin ||
        isNamedFirmLeaveViewer ||
        broadRoleCodes.has(actorRoleNorm) ||
        broadRoleCodes.has(actorRawRoleNorm) ||
        broadRoleCodes.has(actorRoleIdNorm) ||
        actorTitleNorm.includes('managing partner') ||
        actorTitleNorm.includes('hr') ||
        actorTitleNorm.includes('human resource') ||
        actorTitleNorm.includes('people operations') ||
        actorTitleNorm.includes('finance') ||
        actorTitleNorm.includes('administration') ||
        actorTitleNorm.includes('executive') ||
        Boolean(
          verifiedPbActor.can_approve_leave === true ||
            verifiedPbActor.is_level1_approver ||
            verifiedPbActor.is_level2_approver ||
            verifiedPbActor.is_final_approver ||
            matchedDbEmployee?.can_approve_leave === true ||
            matchedDbEmployee?.canApproveLeave === true ||
            matchedDbUser?.canApproveLeave === true ||
            matchedDbUser?.can_approve_leave === true ||
            matchedDbUser?.isLevel1Approver ||
            matchedDbUser?.isLevel2Approver ||
            matchedDbUser?.isFinalApprover
        )
    );

    const suTokenMaybe = await getPbSuperuserToken();
    if (!isBroadLeaveViewer) {
      // Cross-device authority check against live PocketBase `employees.can_approve_leave`
      const empCheckToken = suTokenMaybe || verifiedSession!.token;
      if (empCheckToken && (verifiedEmail || verifiedId)) {
        const filters: string[] = [];
        if (verifiedId) filters.push(`user_id="${escapePbFilter(verifiedId)}"`);
        if (verifiedEmail) filters.push(`email="${escapePbFilter(verifiedEmail)}"`);
        const empLookup = await pbListCollectionWithMeta<any>('employees', empCheckToken, {
          perPage: '10',
          filter: filters.join(' || '),
        });
        const liveEmp = empLookup.items.find((e: any) => {
          const st = String(e?.status || '').trim().toLowerCase();
          return (
            e?.can_approve_leave === true &&
            e?.is_suspended !== true &&
            st !== 'inactive' &&
            st !== 'terminated' &&
            st !== 'suspended'
          );
        });
        if (liveEmp) {
          isBroadLeaveViewer = true;
          upsertMirroredEmployeesToDb([liveEmp], { pruneMissing: false });
        }
      }
    }

    const suToken = isBroadLeaveViewer ? suTokenMaybe : null;
    const effectiveToken = suToken || verifiedSession!.token;
    const authMode = suToken ? 'superuser' : 'forwarded_user';
    let pbRes = await pbListCollectionWithMeta<any>('leave_requests', effectiveToken, {
      sort: '-created',
      perPage: '200',
    });
    if (!pbRes.ok || pbRes.items.length === 0) {
      const unsortedRes = await pbListCollectionWithMeta<any>('leave_requests', effectiveToken, {
        perPage: '200',
      });
      if (unsortedRes.items.length > 0 || (!pbRes.ok && unsortedRes.ok)) {
        pbRes = unsortedRes;
      }
    }

    const configuredHolidays = getServerConfiguredHolidays();

    if (pbRes.items.length > 0) {
      upsertMirroredLeaveRequestsToDb(pbRes.items, {
        pruneMissing: Boolean(suToken && isBroadLeaveViewer),
      });
    }

    const db = readDatabase();
    const mirroredLeaves: any[] = Array.isArray((db as any).leaveRequests) ? (db as any).leaveRequests : [];

    if (!pbRes.ok && pbRes.items.length === 0) {
      if (isBroadLeaveViewer && mirroredLeaves.length > 0) {
        return res.json({
          success: true,
          data: sortServerLeaveRecordsDeterministic(
            mirroredLeaves.map((item) => normalizeServerLeaveRecord(item, configuredHolidays))
          ),
          authoritative: false,
          authMode,
          pbOk: false,
          pbStatus: pbRes.status,
          source: 'server_mirror',
        });
      }
      return res.status(pbRes.status >= 400 && pbRes.status < 600 ? pbRes.status : 502).json({
        success: false,
        data: [],
        authoritative: false,
        authMode,
        pbOk: false,
        pbStatus: pbRes.status,
        error: 'Unable to fetch leave requests from the server.',
      });
    }

    let finalLeaves = pbRes.items.map((item) =>
      normalizeServerLeaveRecord(item, configuredHolidays)
    );
    if (mirroredLeaves.length > 0) {
      const byId = new Map<string, any>();
      if (isBroadLeaveViewer) {
        mirroredLeaves.forEach((item: any) => {
          const lid = String(item?.id || '').trim();
          if (lid) byId.set(lid, normalizeServerLeaveRecord(item, configuredHolidays));
        });
      } else {
        const actorIds = new Set(
          [verifiedId, matchedDbUser?.id, matchedDbEmployee?.id, matchedDbEmployee?.user_id]
            .map((v) => String(v || '').trim().toLowerCase())
            .filter(Boolean)
        );
        mirroredLeaves.forEach((item: any) => {
          const lid = String(item?.id || '').trim();
          if (!lid) return;
          const emb = parseServerLeaveEmbeddedMeta(item) || {};
          const relatedIds = [
            item.employee_id,
            item.user_id,
            item.requester_user_id,
            item.requester_employee_id,
            item.approved_by,
            item.level1_approver_id,
            item.level1_approver_user_id,
            item.level1_approver_employee_id,
            item.final_approver_id,
            item.final_approver_user_id,
            item.final_approver_employee_id,
            item.forwarded_by_id,
            item.forwarded_by_user_id,
            item.forwarded_by_employee_id,
            emb.ru,
            emb.re,
            emb.l1i,
            emb.l1u,
            emb.l1e,
            emb.fi,
            emb.fu,
            emb.fe,
            emb.fbi,
            emb.fbu,
            emb.fbe,
          ]
            .map((v) => String(v || '').trim().toLowerCase())
            .filter(Boolean);
          const relatedEmails = [
            item.employee_email,
            item.requester_email,
            item.level1_approver_email,
            item.final_approver_email,
            item.forwarded_by_email,
            emb.rem,
            emb.l1em,
            emb.fem,
            emb.fbem,
          ]
            .map((v) => String(v || '').trim().toLowerCase())
            .filter(Boolean);
          const isRelated =
            relatedIds.some((rid) => actorIds.has(rid)) ||
            (Boolean(verifiedEmail) && relatedEmails.includes(verifiedEmail));
          if (isRelated) {
            byId.set(lid, normalizeServerLeaveRecord(item, configuredHolidays));
          }
        });
      }

      pbRes.items.forEach((item: any) => {
        const lid = String(item?.id || '').trim();
        if (lid) {
          const normalizedItem = normalizeServerLeaveRecord(item, configuredHolidays);
          byId.set(lid, mergeTwoLeaveRecordsServer(byId.get(lid), normalizedItem));
        }
      });
      finalLeaves = Array.from(byId.values());
    }

    finalLeaves = sortServerLeaveRecordsDeterministic(
      finalLeaves.map((item) => normalizeServerLeaveRecord(item, configuredHolidays))
    );

    return res.json({
      success: true,
      data: finalLeaves,
      authoritative: Boolean(suToken && isBroadLeaveViewer),
      authMode,
      pbOk: pbRes.ok,
      pbStatus: pbRes.status,
      source: pbRes.ok ? 'pocketbase_merged' : 'server_mirror',
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to read leave requests.',
    });
  }
});

// Authenticated backend route for Leave Final Approval, Forwarding to another Approver, and Declining
const handleLeaveWorkflowAction = async (
  req: Request,
  res: Response,
  forcedAction?: 'final_approve' | 'forward' | 'reject'
) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedSession = bearerToken ? await pbVerifyUserSession(bearerToken) : null;
    const verifiedPbActor = verifiedSession?.record || null;
    if (!verifiedPbActor) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to act on leave requests.',
      });
    }

    const leaveId = String(req.params?.id || '').trim();
    if (!leaveId || !/^[A-Za-z0-9_-]{4,64}$/.test(leaveId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid leave request identifier.',
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(forcedAction || body.action || '').trim().toLowerCase();
    if (action !== 'final_approve' && action !== 'forward' && action !== 'reject') {
      return res.status(400).json({
        success: false,
        error: 'Unsupported leave action. Expected final_approve, forward, or reject.',
      });
    }

    const cleanNote = String(body.note || body.reason || '').trim().slice(0, 500);
    if (action === 'reject' && !cleanNote) {
      return res.status(400).json({
        success: false,
        error: 'A comment or reason is required before declining a leave request.',
      });
    }

    const dbSnapshot = readDatabase();
    const verifiedEmail = String(verifiedPbActor.email || '').trim().toLowerCase();
    const verifiedId = String(verifiedPbActor.id || '').trim();
    const matchedDbUser: any = (dbSnapshot.users || []).find(
      (u: any) =>
        (verifiedId && String(u?.id || '').trim() === verifiedId) ||
        (verifiedEmail && String(u?.email || '').trim().toLowerCase() === verifiedEmail)
    );
    const matchedDbEmployee: any = (Array.isArray((dbSnapshot as any).employees)
      ? (dbSnapshot as any).employees
      : []
    ).find(
      (e: any) =>
        (verifiedId && String(e?.user_id || e?.id || '').trim() === verifiedId) ||
        (verifiedEmail && String(e?.email || '').trim().toLowerCase() === verifiedEmail)
    );

    const actorRole = resolveCanonicalRole(
      verifiedPbActor.role_id ||
        verifiedPbActor.role ||
        matchedDbUser?.roleId ||
        matchedDbUser?.role,
      verifiedPbActor.role_title ||
        matchedDbUser?.roleTitle ||
        matchedDbEmployee?.job_title,
      verifiedPbActor.is_super_admin ?? matchedDbUser?.isSuperAdmin,
      verifiedEmail
    );
    const actorName = String(
      verifiedPbActor.full_name ||
        verifiedPbActor.name ||
        matchedDbUser?.name ||
        matchedDbEmployee?.full_name ||
        verifiedEmail ||
        'Approver'
    ).trim();
    const actorEmployeeId = String(
      matchedDbEmployee?.id || verifiedPbActor.employee_id || ''
    ).trim() || null;

    const actorIdSet = new Set(
      [verifiedId, matchedDbUser?.id, actorEmployeeId]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const matchesActorIdentity = (
      ids: Array<string | null | undefined>,
      emails: Array<string | null | undefined>,
      names: Array<string | null | undefined>
    ): boolean => {
      for (const id of ids) {
        const norm = String(id || '').trim().toLowerCase();
        if (norm && actorIdSet.has(norm)) return true;
      }
      if (verifiedEmail) {
        for (const em of emails) {
          if (String(em || '').trim().toLowerCase() === verifiedEmail) return true;
        }
      }
      const actorNameNorm = actorName.toLowerCase().replace(/\s+/g, ' ');
      if (actorNameNorm && actorNameNorm.split(' ').length >= 2) {
        for (const n of names) {
          if (String(n || '').trim().toLowerCase().replace(/\s+/g, ' ') === actorNameNorm) {
            return true;
          }
        }
      }
      return false;
    };

    // Load current leave record from PocketBase (preferred) or central mirror
    const suToken = await getPbSuperuserToken();
    const readToken = suToken || verifiedSession!.token;
    const authMode = suToken ? 'superuser' : 'forwarded_user';
    const isPbId = /^[a-z0-9]{15}$/i.test(leaveId);
    let existingLeave: any = null;
    if (isPbId) {
      const pbOne = await pbRequest<any>(
        `/api/collections/leave_requests/records/${encodeURIComponent(leaveId)}`,
        { method: 'GET', token: readToken }
      );
      if (pbOne.ok && pbOne.data) {
        existingLeave = pbOne.data;
      }
    }
    const mirroredList: any[] = Array.isArray((dbSnapshot as any).leaveRequests)
      ? (dbSnapshot as any).leaveRequests
      : [];
    const mirroredRecord = mirroredList.find((r: any) => String(r?.id || '').trim() === leaveId) || null;
    if (mirroredRecord) {
      existingLeave = mergeTwoLeaveRecordsServer(mirroredRecord, existingLeave);
    }
    if (!existingLeave) {
      return res.status(404).json({
        success: false,
        error: 'Leave request record not found.',
      });
    }

    const embedded = parseServerLeaveEmbeddedMeta(existingLeave) || {};
    const currentStage = String(
      existingLeave.workflow_stage ||
        existingLeave.workflowStage ||
        embedded.st ||
        embedded.workflowStage ||
        ''
    )
      .trim()
      .toLowerCase();
    const currentStatus = String(existingLeave.status || '').trim().toLowerCase();

    const isAlreadyApproved =
      currentStage === 'approved' ||
      currentStage === 'final_approved' ||
      ((currentStatus === 'approved' || currentStatus === 'active' || currentStatus === 'on leave') &&
        currentStage !== 'level1_approved' &&
        currentStage !== 'awaiting_final_approval' &&
        currentStage !== 'forwarded');
    if (isAlreadyApproved) {
      return res.status(403).json({
        success: false,
        error: 'Approved leave requests cannot be edited, withdrawn, or modified.',
      });
    }
    if (
      currentStage === 'rejected' ||
      currentStage === 'declined' ||
      currentStage === 'cancelled' ||
      currentStage === 'canceled' ||
      currentStage === 'withdrawn' ||
      currentStatus === 'rejected' ||
      currentStatus === 'declined' ||
      currentStatus === 'cancelled' ||
      currentStatus === 'canceled'
    ) {
      return res.status(409).json({
        success: false,
        error: 'Only pending leave requests can be approved, forwarded, or declined.',
      });
    }

    // Block self-approval / self-forwarding
    const isRequester = matchesActorIdentity(
      [
        existingLeave.employee_id,
        existingLeave.user_id,
        existingLeave.requester_user_id,
        existingLeave.requester_employee_id,
        embedded.ru,
        embedded.re,
      ],
      [existingLeave.employee_email, existingLeave.requester_email, embedded.rem],
      [existingLeave.employee_name, existingLeave.requester_name, embedded.rn]
    );
    if (isRequester && !actorRole.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Self-approval is not permitted. You cannot approve, forward, or decline your own leave request.',
      });
    }

    const assignedL1Ids = [
      existingLeave.level1_approver_id,
      existingLeave.level1_approver_user_id,
      existingLeave.level1_approver_employee_id,
      embedded.l1i,
      embedded.l1u,
      embedded.l1e,
    ].filter(Boolean);
    const assignedL1Emails = [existingLeave.level1_approver_email, embedded.l1em].filter(Boolean);
    const assignedL1Names = [existingLeave.level1_approver_name, embedded.l1n].filter(Boolean);
    const hasAssignedL1 = assignedL1Ids.length > 0 || assignedL1Emails.length > 0 || assignedL1Names.length > 0;

    const assignedFinalIds = [
      existingLeave.final_approver_id,
      existingLeave.final_approver_user_id,
      existingLeave.final_approver_employee_id,
      embedded.fi,
      embedded.fu,
      embedded.fe,
    ].filter(Boolean);
    const assignedFinalEmails = [existingLeave.final_approver_email, embedded.fem].filter(Boolean);
    const assignedFinalNames = [existingLeave.final_approver_name, embedded.fn].filter(Boolean);
    const hasAssignedFinal =
      assignedFinalIds.length > 0 || assignedFinalEmails.length > 0 || assignedFinalNames.length > 0;

    let isAuthorizedUnassignedApprover = Boolean(
      actorRole.isSuperAdmin ||
        verifiedPbActor.can_approve_leave === true ||
        verifiedPbActor.is_level1_approver ||
        verifiedPbActor.is_level2_approver ||
        verifiedPbActor.is_final_approver ||
        verifiedPbActor.is_branch_admin ||
        matchedDbEmployee?.can_approve_leave === true ||
        matchedDbEmployee?.canApproveLeave === true ||
        matchedDbUser?.canApproveLeave === true ||
        matchedDbUser?.can_approve_leave === true ||
        matchedDbUser?.isLevel1Approver ||
        matchedDbUser?.isLevel2Approver ||
        matchedDbUser?.isFinalApprover ||
        verifiedEmail === 'barbaranyangoma@mkadvocates.ug' ||
        verifiedEmail === 'janetkemigisa@mkadvocates.ug' ||
        verifiedEmail === 'charlesmuhumuza@mkadvocates.ug' ||
        verifiedEmail === 'infosightug@gmail.com' ||
        ['managing_partner', 'partner', 'hr_manager', 'hr_admin', 'administration_finance', 'finance_admin', 'admin_finance_assistant', 'branch_admin', 'super_admin'].includes(
          String(actorRole.role || '').trim().toLowerCase()
        )
    );
    const needsUnassignedApproverCheck =
      (currentStage === 'awaiting_final_approval' || currentStage === 'forwarded')
        ? !hasAssignedFinal
        : !hasAssignedL1;
    if (!isAuthorizedUnassignedApprover && needsUnassignedApproverCheck && (verifiedEmail || verifiedId)) {
      const empFilters: string[] = [];
      if (verifiedId) empFilters.push(`user_id="${escapePbFilter(verifiedId)}"`);
      if (verifiedEmail) empFilters.push(`email="${escapePbFilter(verifiedEmail)}"`);
      const empLookup = await pbListCollectionWithMeta<any>('employees', readToken, {
        perPage: '10',
        filter: empFilters.join(' || '),
      });
      const liveEmp = empLookup.items.find((e: any) => {
        const st = String(e?.status || '').trim().toLowerCase();
        return (
          e?.can_approve_leave === true &&
          e?.is_suspended !== true &&
          st !== 'inactive' &&
          st !== 'terminated' &&
          st !== 'suspended'
        );
      });
      if (liveEmp) {
        isAuthorizedUnassignedApprover = true;
        upsertMirroredEmployeesToDb([liveEmp], { pruneMissing: false });
      }
    }

    if (currentStage === 'awaiting_final_approval' || currentStage === 'forwarded') {
      if (hasAssignedFinal) {
        if (!actorRole.isSuperAdmin && !matchesActorIdentity(assignedFinalIds, assignedFinalEmails, assignedFinalNames)) {
          return res.status(403).json({
            success: false,
            error: `Only the assigned approver (${String(assignedFinalNames[0] || assignedFinalEmails[0] || 'assigned approver')}) can act on this leave request.`,
          });
        }
      } else if (!isAuthorizedUnassignedApprover) {
        return res.status(403).json({
          success: false,
          error: 'You are not authorized to act on this leave request.',
        });
      }
    } else if (hasAssignedL1) {
      if (!actorRole.isSuperAdmin && !matchesActorIdentity(assignedL1Ids, assignedL1Emails, assignedL1Names)) {
        return res.status(403).json({
          success: false,
          error: `Only the assigned approver (${String(assignedL1Names[0] || assignedL1Emails[0] || 'assigned approver')}) can act on this leave request.`,
        });
      }
    } else if (!isAuthorizedUnassignedApprover) {
      return res.status(403).json({
        success: false,
        error: 'You are not authorized to act on this leave request.',
      });
    }

    const nowIso = new Date().toISOString();
    const rawExistingReason = String(existingLeave.reason || '');
    const markerIdx = rawExistingReason.indexOf('[MK_LEAVE_META]:');
    const cleanBaseReason = (
      markerIdx >= 0 ? rawExistingReason.slice(0, markerIdx) : rawExistingReason
    ).trim();

    let nextCompact: Record<string, any> = {
      v: 1,
      ...embedded,
    };

    let nextRecordPatch: Record<string, any> = {};
    let coreFallbackPatch: Record<string, any> = {};

    if (action === 'forward') {
      const forwardTo = body.forwardTo && typeof body.forwardTo === 'object' ? body.forwardTo : null;
      const targetId = String(forwardTo?.id || forwardTo?.userId || forwardTo?.employeeId || '').trim() || null;
      const targetUserId = String(forwardTo?.userId || '').trim() || null;
      const targetEmpId = String(forwardTo?.employeeId || '').trim() || null;
      const targetEmail = String(forwardTo?.email || '').trim().toLowerCase() || null;
      const targetName = String(forwardTo?.name || forwardTo?.label || targetEmail || '').trim();
      if (!targetName || (!targetId && !targetUserId && !targetEmpId && !targetEmail)) {
        return res.status(400).json({
          success: false,
          error: 'Please select a staff member or approver to forward this leave request to.',
        });
      }

      const targetMatchesActor = matchesActorIdentity(
        [targetId, targetUserId, targetEmpId],
        [targetEmail],
        [targetName]
      );
      if (targetMatchesActor) {
        return res.status(400).json({
          success: false,
          error: 'Please select a different staff member to forward this leave request to.',
        });
      }

      const requesterIds = new Set(
        [
          existingLeave.employee_id,
          existingLeave.user_id,
          existingLeave.requester_user_id,
          existingLeave.requester_employee_id,
          embedded.ru,
          embedded.re,
        ]
          .map((v) => String(v || '').trim().toLowerCase())
          .filter(Boolean)
      );
      const requesterEmail = String(
        existingLeave.requester_email || existingLeave.employee_email || embedded.rem || ''
      )
        .trim()
        .toLowerCase();
      const targetIsRequester =
        [targetId, targetUserId, targetEmpId].some(
          (v) => v && requesterIds.has(String(v).trim().toLowerCase())
        ) ||
        (Boolean(requesterEmail) && Boolean(targetEmail) && requesterEmail === targetEmail);
      if (targetIsRequester) {
        return res.status(400).json({
          success: false,
          error: 'The requester cannot be selected as the approver on their own leave request.',
        });
      }

      // Strictly verify the forwarded recipient is an active staff/user with can_approve_leave === true
      const [pbEmployees, pbUsers] = await Promise.all([
        pbListCollection<any>('employees', readToken).catch(() => []),
        pbListCollection<any>('users', readToken).catch(() => []),
      ]);
      const dbEmployees: any[] = Array.isArray((dbSnapshot as any).employees)
        ? (dbSnapshot as any).employees
        : [];
      const dbUsers: any[] = Array.isArray((dbSnapshot as any).users)
        ? (dbSnapshot as any).users
        : [];
      const targetIdTokens = new Set(
        [targetId, targetUserId, targetEmpId]
          .map((v) => String(v || '').trim().toLowerCase())
          .filter(Boolean)
      );
      const matchesForwardTargetRecord = (rec: any): boolean => {
        if (!rec || typeof rec !== 'object') return false;
        const recIds = [rec.id, rec.employee_id, rec.employeeId, rec.user_id, rec.userId]
          .map((v) => String(v || '').trim().toLowerCase())
          .filter(Boolean);
        if (recIds.some((idToken) => targetIdTokens.has(idToken))) return true;
        const recEmail = String(rec.email || '').trim().toLowerCase();
        if (targetEmail && recEmail && recEmail === targetEmail) return true;
        return false;
      };
      const matchedPbEmp = pbEmployees.find(matchesForwardTargetRecord) || null;
      const matchedDbEmp = dbEmployees.find(matchesForwardTargetRecord) || null;
      const matchedPbUser = pbUsers.find(matchesForwardTargetRecord) || null;
      const matchedDbUser = dbUsers.find(matchesForwardTargetRecord) || null;
      const matchedTargetRecords = [
        matchedPbEmp,
        matchedDbEmp,
        matchedPbUser,
        matchedDbUser,
      ].filter(Boolean);

      const isRecordInactiveOrSuspended = (rec: any): boolean => {
        if (!rec) return false;
        if (rec.is_suspended === true || rec.isSuspended === true) return true;
        const st = String(rec.status || '').trim().toLowerCase();
        return st === 'inactive' || st === 'terminated' || st === 'suspended';
      };

      if (matchedTargetRecords.some(isRecordInactiveOrSuspended)) {
        return res.status(400).json({
          success: false,
          error:
            'Selected recipient is inactive or suspended and cannot approve leave requests.',
        });
      }

      const resolveStrictCanApproveLeave = (): boolean => {
        if (matchedPbEmp && typeof matchedPbEmp.can_approve_leave === 'boolean') {
          return matchedPbEmp.can_approve_leave === true;
        }
        if (
          matchedDbEmp &&
          (typeof matchedDbEmp.can_approve_leave === 'boolean' ||
            typeof matchedDbEmp.canApproveLeave === 'boolean')
        ) {
          return Boolean(matchedDbEmp.can_approve_leave ?? matchedDbEmp.canApproveLeave);
        }
        if (matchedPbUser && typeof matchedPbUser.can_approve_leave === 'boolean') {
          return matchedPbUser.can_approve_leave === true;
        }
        if (
          matchedDbUser &&
          (typeof matchedDbUser.can_approve_leave === 'boolean' ||
            typeof matchedDbUser.canApproveLeave === 'boolean')
        ) {
          return Boolean(matchedDbUser.can_approve_leave ?? matchedDbUser.canApproveLeave);
        }
        return false;
      };

      if (!resolveStrictCanApproveLeave()) {
        return res.status(400).json({
          success: false,
          error:
            'No eligible approver is configured yet. Selected recipient must be an active approver with leave approval authority enabled.',
        });
      }

      const routeType =
        body.routeType === 'kampala_admin_partner_proxy'
          ? 'kampala_admin_partner_proxy'
          : 'final_approver';
      const actingProxy = routeType === 'kampala_admin_partner_proxy';
      const prevFh = Array.isArray(embedded.fh) ? embedded.fh : [];
      const nextFh = [
        ...prevFh.slice(-4),
        {
          fn: actorName.slice(0, 80),
          ...(verifiedEmail ? { fe: verifiedEmail.slice(0, 80) } : {}),
          tn: targetName.slice(0, 80),
          ...(targetEmail ? { te: targetEmail.slice(0, 80) } : {}),
          ...(cleanNote ? { nt: cleanNote.slice(0, 160) } : {}),
          at: nowIso,
        },
      ];

      nextCompact = {
        ...nextCompact,
        v: 1,
        st: 'awaiting_final_approval',
        ...(currentStage === '' || currentStage === 'pending_level1'
          ? {
              l1i: nextCompact.l1i || verifiedId,
              l1u: nextCompact.l1u || verifiedId,
              ...(actorEmployeeId ? { l1e: nextCompact.l1e || actorEmployeeId } : {}),
              l1em: nextCompact.l1em || verifiedEmail,
              l1n: nextCompact.l1n || actorName,
              l1d: 'Approved',
              ...(cleanNote ? { l1nt: cleanNote.slice(0, 300) } : {}),
              l1at: nextCompact.l1at || nowIso,
            }
          : {}),
        frt: routeType,
        fi: targetId || targetUserId || targetEmpId,
        ...(targetUserId ? { fu: targetUserId } : {}),
        ...(targetEmpId ? { fe: targetEmpId } : {}),
        ...(targetEmail ? { fem: targetEmail } : {}),
        fn: targetName,
        ...(actingProxy ? { px: 1 } : {}),
        fbi: verifiedId,
        fbu: verifiedId,
        ...(actorEmployeeId ? { fbe: actorEmployeeId } : {}),
        fbem: verifiedEmail,
        fbn: actorName,
        fbat: nowIso,
        ...(cleanNote ? { fbnt: cleanNote.slice(0, 300) } : {}),
        fh: nextFh,
      };
      delete nextCompact.fd;
      delete nextCompact.fat;
      delete nextCompact.dfa;

      const pbTargetApproverId =
        targetUserId && /^[a-z0-9]{15}$/i.test(targetUserId)
          ? targetUserId
          : targetId && /^[a-z0-9]{15}$/i.test(targetId) && targetId !== targetEmpId
          ? targetId
          : undefined;

      nextRecordPatch = {
        status: 'Pending',
        workflow_stage: 'awaiting_final_approval',
        final_route_type: routeType,
        final_approver_id: targetId,
        final_approver_user_id: targetUserId,
        final_approver_employee_id: targetEmpId,
        final_approver_email: targetEmail,
        final_approver_name: targetName,
        acting_on_behalf_of_partner: actingProxy,
        forwarded_by_id: verifiedId,
        forwarded_by_user_id: verifiedId,
        forwarded_by_employee_id: actorEmployeeId,
        forwarded_by_email: verifiedEmail,
        forwarded_by_name: actorName,
        forwarded_at: nowIso,
        forwarded_note: cleanNote || null,
        ...(pbTargetApproverId ? { approved_by: pbTargetApproverId } : {}),
      };
      coreFallbackPatch = {
        status: 'Pending',
        ...(pbTargetApproverId ? { approved_by: pbTargetApproverId } : {}),
      };
    } else if (action === 'final_approve') {
      const isDirect = currentStage === '' || currentStage === 'pending_level1' || currentStage === 'level1_approved';
      nextCompact = {
        ...nextCompact,
        v: 1,
        st: 'approved',
        ...(isDirect && (currentStage === '' || currentStage === 'pending_level1')
          ? {
              l1i: nextCompact.l1i || verifiedId,
              l1u: nextCompact.l1u || verifiedId,
              ...(actorEmployeeId ? { l1e: nextCompact.l1e || actorEmployeeId } : {}),
              l1em: nextCompact.l1em || verifiedEmail,
              l1n: nextCompact.l1n || actorName,
              l1d: 'Approved',
              ...(cleanNote ? { l1nt: cleanNote.slice(0, 300) } : {}),
              l1at: nextCompact.l1at || nowIso,
            }
          : {}),
        fi: verifiedId,
        fu: verifiedId,
        ...(actorEmployeeId ? { fe: actorEmployeeId } : {}),
        fem: verifiedEmail,
        fn: actorName,
        fd: 'Approved',
        ...(cleanNote ? { fnt: cleanNote.slice(0, 300) } : {}),
        fat: nowIso,
        ...(isDirect ? { dfa: 1 } : {}),
      };

      const pbActorId = /^[a-z0-9]{15}$/i.test(verifiedId) ? verifiedId : undefined;
      nextRecordPatch = {
        status: 'Approved',
        workflow_stage: 'approved',
        final_approver_id: verifiedId,
        final_approver_user_id: verifiedId,
        final_approver_employee_id: actorEmployeeId,
        final_approver_email: verifiedEmail,
        final_approver_name: actorName,
        final_decision: 'Approved',
        final_note: cleanNote || null,
        final_decided_at: nowIso,
        direct_final_approval: isDirect,
        ...(pbActorId ? { approved_by: pbActorId } : {}),
      };
      coreFallbackPatch = {
        status: 'Approved',
        ...(pbActorId ? { approved_by: pbActorId } : {}),
      };
    } else {
      // reject
      nextCompact = {
        ...nextCompact,
        v: 1,
        st: 'rejected',
        fd: 'Rejected',
        fnt: cleanNote.slice(0, 300),
        fat: nowIso,
        rr: cleanNote.slice(0, 300),
        rb: actorName,
        rs: currentStage === 'awaiting_final_approval' ? 'final' : 'level1',
      };
      const pbActorId = /^[a-z0-9]{15}$/i.test(verifiedId) ? verifiedId : undefined;
      nextRecordPatch = {
        status: 'Rejected',
        workflow_stage: 'rejected',
        rejection_reason: cleanNote,
        rejected_by: actorName,
        rejected_stage: currentStage === 'awaiting_final_approval' ? 'final' : 'level1',
        final_decision: 'Rejected',
        final_note: cleanNote,
        final_decided_at: nowIso,
        ...(pbActorId ? { approved_by: pbActorId } : {}),
      };
      coreFallbackPatch = {
        status: 'Rejected',
        ...(pbActorId ? { approved_by: pbActorId } : {}),
      };
    }

    const configuredHolidays = getServerConfiguredHolidays();
    const normalizedDaysCount = computeServerLeaveWorkingDays(existingLeave, configuredHolidays);
    if (normalizedDaysCount > 0) {
      nextCompact = {
        ...nextCompact,
        rwd: normalizedDaysCount,
        cwd: normalizedDaysCount,
      };
      nextRecordPatch = {
        ...nextRecordPatch,
        days_count: normalizedDaysCount,
      };
    }

    const serializedMeta = JSON.stringify(nextCompact);
    const embeddedReason = cleanBaseReason
      ? `${cleanBaseReason}\n\n[MK_LEAVE_META]:${serializedMeta}`
      : `[MK_LEAVE_META]:${serializedMeta}`;

    let persistedToPocketBase = false;
    let pbUpdatedRecord: any = null;
    let lastPbPatchStatus: number | null = null;
    let lastPbPatchError: string | null = null;
    if (isPbId) {
      const fullPbPayload = {
        ...nextRecordPatch,
        reason: embeddedReason,
      };
      const attemptPayloads = [
        fullPbPayload,
        {
          ...coreFallbackPatch,
          ...(normalizedDaysCount > 0 ? { days_count: normalizedDaysCount } : {}),
          reason: embeddedReason,
        },
        { ...coreFallbackPatch, reason: embeddedReason },
        { status: coreFallbackPatch.status, reason: embeddedReason },
      ];
      for (const payload of attemptPayloads) {
        const patchRes = await pbRequest<any>(
          `/api/collections/leave_requests/records/${encodeURIComponent(leaveId)}`,
          {
            method: 'PATCH',
            token: readToken,
            body: payload,
          }
        );
        lastPbPatchStatus = patchRes.status;
        if (patchRes.ok && patchRes.data) {
          persistedToPocketBase = true;
          pbUpdatedRecord = patchRes.data;
          lastPbPatchError = null;
          break;
        }
        lastPbPatchError = patchRes.error || `Server HTTP ${patchRes.status}`;
        if (patchRes.status !== 400) {
          break;
        }
      }
    }

    const updatedMirroredRecord = normalizeServerLeaveRecord(
      {
        ...existingLeave,
        ...nextRecordPatch,
        ...(pbUpdatedRecord || {}),
        id: leaveId,
        reason: embeddedReason,
        updated: nowIso,
      },
      configuredHolidays
    );
    upsertMirroredLeaveRequestsToDb([updatedMirroredRecord]);

    return res.json({
      success: true,
      persistedToPocketBase,
      authMode,
      pbStatus: lastPbPatchStatus,
      pbError: persistedToPocketBase ? null : lastPbPatchError,
      data: updatedMirroredRecord,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to update leave request.',
    });
  }
};

app.post('/api/hr/leave-requests/:id/action', (req: Request, res: Response) =>
  handleLeaveWorkflowAction(req, res)
);
app.post('/api/hr/leave-requests/:id/approve', (req: Request, res: Response) =>
  handleLeaveWorkflowAction(req, res, 'final_approve')
);
app.post('/api/hr/leave-requests/:id/forward', (req: Request, res: Response) =>
  handleLeaveWorkflowAction(req, res, 'forward')
);

app.post('/api/hr/employees/save', async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedSession = bearerToken ? await pbVerifyUserSession(bearerToken) : null;
    const verifiedPbActor = verifiedSession?.record || null;
    if (!verifiedPbActor) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to save Employee Directory records.',
      });
    }

    const actorRole = resolveCanonicalRole(
      verifiedPbActor.role_id || verifiedPbActor.role,
      verifiedPbActor.role_title,
      verifiedPbActor.is_super_admin,
      verifiedPbActor.email
    );
    const actorRoleNorm = String(actorRole.role || '').toLowerCase();
    const actorRoleIdNorm = String(verifiedPbActor.role_id || actorRole.roleId || '').trim().toLowerCase();
    const actorTitleNorm = String(verifiedPbActor.role_title || actorRole.roleTitle || '').toLowerCase();
    const isAdminFinanceAssistantActor = Boolean(
      !actorRole.isSuperAdmin &&
        actorRoleNorm !== 'managing_partner' &&
        (actorRoleNorm === 'admin_finance_assistant' ||
          actorRoleIdNorm === 'role_admin_finance_assistant' ||
          actorRoleIdNorm === 'admin_finance_assistant' ||
          actorTitleNorm.includes('admin & finance assistant') ||
          actorTitleNorm.includes('admin and finance assistant'))
    );
    const isStandaloneFinanceAssistantActor = Boolean(
      !actorRole.isSuperAdmin &&
        actorRoleNorm !== 'managing_partner' &&
        !isAdminFinanceAssistantActor &&
        (actorRoleNorm === 'finance_assistant' ||
          actorRoleIdNorm === 'role_finance_assistant' ||
          actorRoleIdNorm === 'finance_assistant')
    );
    const isAuthorizedHrWriter = Boolean(
      actorRole.isSuperAdmin ||
        actorRoleNorm === 'managing_partner' ||
        actorRoleNorm === 'partner' ||
        actorRoleNorm === 'administration_finance' ||
        actorRoleNorm === 'finance_admin' ||
        isAdminFinanceAssistantActor ||
        isStandaloneFinanceAssistantActor ||
        actorTitleNorm.includes('finance') ||
        actorTitleNorm.includes('managing partner') ||
        actorTitleNorm.includes('hr')
    );
    if (!isAuthorizedHrWriter) {
      return res.status(403).json({
        success: false,
        error: 'You do not have permission to modify Employee Directory records.',
      });
    }

    const rawPayload = (req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {}) as Record<string, any>;
    const requestedEmployeeId = String(req.body?.employeeId || '').trim();
    const requestedUserId = String(req.body?.userId || rawPayload.user_id || '').trim();
    const cleanEmail = String(req.body?.email || rawPayload.email || '').trim().toLowerCase();
    const profileSyncOnly = Boolean(req.body?.profileSyncOnly);
    const isAssistantActor = isAdminFinanceAssistantActor || isStandaloneFinanceAssistantActor;

    const sanitizedPayload: Record<string, any> = {
      ...rawPayload,
      ...(rawPayload.email !== undefined
        ? { email: cleanEmail || null }
        : {}),
    };
    if (isAssistantActor) {
      delete sanitizedPayload.can_approve_leave;
      delete sanitizedPayload.canApproveLeave;
      delete sanitizedPayload.is_level1_approver;
      delete sanitizedPayload.is_level2_approver;
      delete sanitizedPayload.is_final_approver;
    }

    const suToken = await getPbSuperuserToken();
    const effectiveToken = suToken || verifiedSession!.token;
    const authMode = suToken ? 'superuser' : 'forwarded_user';

    let savedEmployee: any = null;
    let isCreatedAsEmployeeOnly = false;

    const nowIso = new Date().toISOString();
    const canSyncProfileDetails = !isStandaloneFinanceAssistantActor;
    const canSyncApproverFlags = !isAssistantActor;
    const hasExplicitApproverFlags = Boolean(
      canSyncApproverFlags &&
        (sanitizedPayload.can_approve_leave !== undefined ||
          sanitizedPayload.canApproveLeave !== undefined ||
          sanitizedPayload.is_level1_approver !== undefined ||
          sanitizedPayload.is_level2_approver !== undefined ||
          sanitizedPayload.is_final_approver !== undefined)
    );
    const resolvedCanApproveForSave = hasExplicitApproverFlags
      ? sanitizedPayload.can_approve_leave !== undefined || sanitizedPayload.canApproveLeave !== undefined
        ? Boolean(sanitizedPayload.can_approve_leave ?? sanitizedPayload.canApproveLeave)
        : Boolean(
            sanitizedPayload.is_level1_approver ||
              sanitizedPayload.is_level2_approver ||
              sanitizedPayload.is_final_approver
          )
      : undefined;
    if (hasExplicitApproverFlags && resolvedCanApproveForSave !== undefined) {
      sanitizedPayload.can_approve_leave = resolvedCanApproveForSave;
      delete sanitizedPayload.canApproveLeave;
    }
    const authoritativeEmployeeFlagOverlay: Record<string, any> = hasExplicitApproverFlags
      ? {
          ...(resolvedCanApproveForSave !== undefined
            ? { can_approve_leave: resolvedCanApproveForSave }
            : {}),
          ...(sanitizedPayload.is_level1_approver !== undefined
            ? { is_level1_approver: Boolean(sanitizedPayload.is_level1_approver) }
            : {}),
          ...(sanitizedPayload.is_level2_approver !== undefined
            ? { is_level2_approver: Boolean(sanitizedPayload.is_level2_approver) }
            : {}),
          ...(sanitizedPayload.is_final_approver !== undefined
            ? { is_final_approver: Boolean(sanitizedPayload.is_final_approver) }
            : {}),
          approverFlagsUpdatedAt: nowIso,
        }
      : {};

    const rawBranchIdInput = String(sanitizedPayload.branch_id || req.body?.branchId || '').trim();
    const rawBranchNameInput = String(
      sanitizedPayload.branch_name || req.body?.branchName || sanitizedPayload.branch || ''
    ).trim();
    delete sanitizedPayload.branch;
    const hasExplicitBranch = Boolean(rawBranchIdInput || rawBranchNameInput);
    const explicitBranchMeta = hasExplicitBranch
      ? resolveCanonicalBranch(rawBranchIdInput, rawBranchNameInput)
      : null;
    if (explicitBranchMeta) {
      sanitizedPayload.branch_id = explicitBranchMeta.id;
      sanitizedPayload.branch_name = explicitBranchMeta.name;
    }

    const rawRoleIdInput = sanitizeRoleValueServer(sanitizedPayload.role_id || req.body?.roleId);
    const rawRoleInput = sanitizeRoleValueServer(sanitizedPayload.role);
    const rawCanonicalRoleTitle = sanitizeRoleValueServer(
      sanitizedPayload.role_title ||
        req.body?.roleTitle ||
        sanitizedPayload.job_title ||
        sanitizedPayload.title ||
        sanitizedPayload.position
    );
    delete sanitizedPayload.job_title;
    delete sanitizedPayload.title;
    delete sanitizedPayload.position;
    const cleanDepartmentInput =
      sanitizedPayload.department !== undefined
        ? sanitizeDepartmentValueServer(sanitizedPayload.department)
        : '';
    if (sanitizedPayload.department !== undefined) {
      if (cleanDepartmentInput) {
        sanitizedPayload.department = cleanDepartmentInput;
      } else {
        delete sanitizedPayload.department;
      }
    }

    const hasExplicitSystemRole = Boolean(rawRoleIdInput || rawRoleInput);
    let explicitRoleMeta =
      actorRole.isSuperAdmin && hasExplicitSystemRole
        ? resolveCanonicalRole(
            rawRoleIdInput || rawRoleInput,
            rawCanonicalRoleTitle,
            undefined,
            cleanEmail
          )
        : null;
    if (!actorRole.isSuperAdmin) {
      // HR cannot assign or escalate system access roles (`role`, `role_id`, admin flags),
      // while clean non-blank `role_title` is persisted as the single canonical title.
      delete sanitizedPayload.role;
      delete sanitizedPayload.role_id;
      delete sanitizedPayload.is_super_admin;
      delete sanitizedPayload.is_branch_admin;
      if (rawCanonicalRoleTitle) {
        sanitizedPayload.role_title = rawCanonicalRoleTitle;
      } else {
        delete sanitizedPayload.role_title;
      }
    } else if (explicitRoleMeta) {
      const isCustomRole =
        rawRoleIdInput.startsWith('role-custom-') || rawRoleInput.startsWith('role-custom-');
      sanitizedPayload.role_id = isCustomRole
        ? rawRoleIdInput || rawRoleInput
        : explicitRoleMeta.roleId;
      sanitizedPayload.role = isCustomRole
        ? rawRoleIdInput || rawRoleInput
        : explicitRoleMeta.role;
      sanitizedPayload.role_title = String(
        rawCanonicalRoleTitle ||
          (isCustomRole ? rawCanonicalRoleTitle : explicitRoleMeta.roleTitle) ||
          explicitRoleMeta.roleTitle
      ).trim();
    } else {
      if (rawCanonicalRoleTitle) {
        sanitizedPayload.role_title = rawCanonicalRoleTitle;
      } else if (isPlaceholderRoleValueServer(sanitizedPayload.role_title) || !String(sanitizedPayload.role_title || '').trim()) {
        delete sanitizedPayload.role_title;
      }
      if (isPlaceholderRoleValueServer(sanitizedPayload.role)) {
        delete sanitizedPayload.role;
      }
      if (isPlaceholderRoleValueServer(sanitizedPayload.role_id)) {
        delete sanitizedPayload.role_id;
      }
    }

    const authoritativeBranchRoleOverlay: Record<string, any> = {
      ...(explicitBranchMeta
        ? {
            branch_id: explicitBranchMeta.id,
            branch_name: explicitBranchMeta.name,
          }
        : {}),
      ...(actorRole.isSuperAdmin && explicitRoleMeta
        ? {
            role_id: sanitizedPayload.role_id,
            role: sanitizedPayload.role,
            role_title: sanitizedPayload.role_title,
            job_title: sanitizedPayload.role_title,
          }
        : rawCanonicalRoleTitle
        ? {
            role_title: rawCanonicalRoleTitle,
            job_title: rawCanonicalRoleTitle,
          }
        : {}),
      ...(cleanDepartmentInput ? { department: cleanDepartmentInput } : {}),
    };

    if (!profileSyncOnly) {
      const saveResult = await withServerEmployeeUpsertLock(async () => {
        // Resolve authoritative PocketBase `employees` record ID in strict canonical priority:
        // 1) valid employeeId, 2) user_id first, 3) normalized email (lowercase/trimmed)
        const isPbId = (val: string) => /^[a-zA-Z0-9]{15}$/.test(val);
        let targetEmpId = '';

        if (requestedEmployeeId && isPbId(requestedEmployeeId)) {
          const directCheck = await pbRequest<any>(
            `/api/collections/employees/records/${encodeURIComponent(requestedEmployeeId)}`,
            { token: effectiveToken }
          );
          if (directCheck.ok && directCheck.data?.id) {
            targetEmpId = String(directCheck.data.id);
          }
        }

        if (!targetEmpId && (requestedUserId || cleanEmail)) {
          const allEmpsRes = await pbListCollectionWithMeta<any>('employees', effectiveToken);
          if (!allEmpsRes.ok) {
            return {
              errorStatus: 502,
              errorMessage: `Could not verify existing employee record before saving (HTTP ${allEmpsRes.status || 'ERR'}).`,
            };
          }
          const allEmps = allEmpsRes.items;
          const pickBestEmp = (list: any[]): any | null => {
            if (list.length === 0) return null;
            if (list.length === 1) return list[0];
            return [...list].sort((a, b) => {
              const aLinked = isPbId(String(a?.user_id || a?.userId || '').trim()) ? 1 : 0;
              const bLinked = isPbId(String(b?.user_id || b?.userId || '').trim()) ? 1 : 0;
              if (bLinked !== aLinked) return bLinked - aLinked;
              const aMs = Date.parse(String(a?.updated || a?.updated_at || '')) || 0;
              const bMs = Date.parse(String(b?.updated || b?.updated_at || '')) || 0;
              return bMs - aMs;
            })[0];
          };

          let matched: any = null;
          if (requestedUserId && isPbId(requestedUserId)) {
            matched =
              pickBestEmp(
                allEmps.filter((e: any) => String(e?.user_id || e?.userId || '').trim() === requestedUserId)
              ) ||
              allEmps.find((e: any) => String(e?.id || '').trim() === requestedUserId) ||
              null;
          }
          if (!matched && cleanEmail) {
            matched = pickBestEmp(
              allEmps.filter((e: any) => String(e?.email || '').trim().toLowerCase() === cleanEmail)
            );
          }
          if (matched?.id) {
            targetEmpId = String(matched.id);
          }
        }

        if (!targetEmpId && isStandaloneFinanceAssistantActor) {
          return {
            errorStatus: 403,
            errorMessage: 'Adding new employee records requires Super Admin or Admin & Finance Assistant authorization.',
          };
        }

        if (!targetEmpId) {
          // New records created from Add Employee are ALWAYS saved as non-system employees (Inactive until provisioned)
          isCreatedAsEmployeeOnly = true;
          sanitizedPayload.is_employee = true;
          sanitizedPayload.has_user_account = false;
          sanitizedPayload.is_system_user = false;
          sanitizedPayload.user_id = null;
          sanitizedPayload.status = 'Inactive';
          sanitizedPayload.is_active = false;
          if (!actorRole.isSuperAdmin) {
            sanitizedPayload.role = 'lawyer';
            sanitizedPayload.role_id = 'role-advocate';
            authoritativeBranchRoleOverlay.role = 'lawyer';
            authoritativeBranchRoleOverlay.role_id = 'role-advocate';
            if (rawCanonicalRoleTitle) {
              sanitizedPayload.role_title = rawCanonicalRoleTitle;
              authoritativeBranchRoleOverlay.role_title = rawCanonicalRoleTitle;
              authoritativeBranchRoleOverlay.job_title = rawCanonicalRoleTitle;
            }
          }
        } else if (!actorRole.isSuperAdmin) {
          // Only Super Admin has the right to convert an employee into a system user or change system roles (`role`/`role_id`/admin flags)
          delete sanitizedPayload.has_user_account;
          delete sanitizedPayload.is_system_user;
          delete sanitizedPayload.user_id;
          delete sanitizedPayload.role;
          delete sanitizedPayload.role_id;
          delete sanitizedPayload.is_super_admin;
          delete sanitizedPayload.is_branch_admin;
        }
        const isExplicitNonSystemSave = Boolean(
          isCreatedAsEmployeeOnly ||
            (sanitizedPayload.is_system_user === false &&
              sanitizedPayload.has_user_account === false &&
              !isPbId(String(sanitizedPayload.user_id || '')))
        );
        if (isExplicitNonSystemSave) {
          sanitizedPayload.status = 'Inactive';
          sanitizedPayload.is_active = false;
        } else if (sanitizedPayload.status !== undefined) {
          const cleanStatusLower = String(sanitizedPayload.status || 'Active').trim().toLowerCase();
          sanitizedPayload.is_active = cleanStatusLower !== 'inactive' && cleanStatusLower !== 'terminated';
        } else if (sanitizedPayload.is_active !== undefined) {
          const explicitActive = Boolean(sanitizedPayload.is_active);
          sanitizedPayload.is_active = explicitActive;
          sanitizedPayload.status = explicitActive ? 'Active' : 'Inactive';
        }

        const pbWriteRes = targetEmpId
          ? await pbWriteEmployeeWithFieldPruning(
              'PATCH',
              `/api/collections/employees/records/${encodeURIComponent(targetEmpId)}`,
              effectiveToken,
              sanitizedPayload
            )
          : await pbWriteEmployeeWithFieldPruning(
              'POST',
              '/api/collections/employees/records',
              effectiveToken,
              sanitizedPayload
            );

        if (!pbWriteRes.ok || !pbWriteRes.data?.id) {
          return {
            errorStatus: pbWriteRes.status >= 400 ? pbWriteRes.status : 502,
            errorMessage: formatServerPbError(
              pbWriteRes,
              'Failed to save employee record.'
            ),
          };
        }

        return {
          employee: {
            ...pbWriteRes.data,
            ...authoritativeBranchRoleOverlay,
            ...authoritativeEmployeeFlagOverlay,
            ...(isExplicitNonSystemSave
              ? {
                  has_user_account: false,
                  is_system_user: false,
                  status: 'Inactive',
                  is_active: false,
                }
              : sanitizedPayload.is_active !== undefined
              ? { is_active: Boolean(sanitizedPayload.is_active) }
              : {}),
            updated: nowIso,
          },
        };
      });

      if ('errorMessage' in saveResult && saveResult.errorMessage) {
        return res.status(saveResult.errorStatus ?? 502).json({
          success: false,
          error: saveResult.errorMessage,
        });
      }

      savedEmployee = saveResult.employee;
      if (savedEmployee?.id || cleanEmail) {
        const dbForClear = readDatabase();
        const beforeDeletedCount = Array.isArray(dbForClear.deletedUsers) ? dbForClear.deletedUsers.length : 0;
        clearPersistedDeletedUser(
          dbForClear,
          savedEmployee?.id ? String(savedEmployee.id) : null,
          cleanEmail || null
        );
        if (
          Array.isArray(dbForClear.deletedUsers) &&
          dbForClear.deletedUsers.length !== beforeDeletedCount
        ) {
          writeDatabase(dbForClear);
        }
      }
      if (savedEmployee?.id) {
        upsertMirroredEmployeesToDb([savedEmployee], { pruneMissing: false });
      }
    } else if (requestedEmployeeId || requestedUserId || cleanEmail) {
      // Even on profileSyncOnly (called after direct PocketBase employee write), ALWAYS mirror the
      // saved employee fields & Leave Approval Authority flags into server_data/firm_database.json
      // so toggling flags persists across reloads even if PocketBase `employees` lacks those columns.
      const isProfileSyncNonSystem = Boolean(
        sanitizedPayload.is_system_user === false &&
          sanitizedPayload.has_user_account === false &&
          !/^[a-zA-Z0-9]{15}$/.test(requestedUserId)
      );
      const mirrorSnapshot: Record<string, any> = {
        ...sanitizedPayload,
        ...authoritativeBranchRoleOverlay,
        ...authoritativeEmployeeFlagOverlay,
        ...(isProfileSyncNonSystem
          ? {
              has_user_account: false,
              is_system_user: false,
              status: 'Inactive',
              is_active: false,
            }
          : sanitizedPayload.status !== undefined
          ? {
              is_active:
                !['inactive', 'terminated'].includes(
                  String(sanitizedPayload.status || 'Active').trim().toLowerCase()
                ),
            }
          : sanitizedPayload.is_active !== undefined
          ? {
              is_active: Boolean(sanitizedPayload.is_active),
              status: Boolean(sanitizedPayload.is_active) ? 'Active' : 'Inactive',
            }
          : {}),
        ...(requestedEmployeeId ? { id: requestedEmployeeId } : {}),
        ...(requestedUserId ? { user_id: requestedUserId } : {}),
        ...(cleanEmail ? { email: cleanEmail } : {}),
        updated: nowIso,
      };
      upsertMirroredEmployeesToDb([mirrorSnapshot], { pruneMissing: false });
      savedEmployee = mirrorSnapshot;
    }

    // Keep linked PocketBase `users` record and central `db.users` synced ONLY for employees who are system users
    const finalEmpId = String(savedEmployee?.id || requestedEmployeeId || '').trim();
    const isPbId = (val: string) => /^[a-zA-Z0-9]{15}$/.test(val);
    const shouldSyncLinkedSystemUser = Boolean(
      !isCreatedAsEmployeeOnly &&
        (savedEmployee?.has_user_account === true ||
          savedEmployee?.is_system_user === true ||
          isPbId(String(savedEmployee?.user_id || '')) ||
          (profileSyncOnly &&
            (sanitizedPayload.has_user_account === true ||
              sanitizedPayload.is_system_user === true ||
              isPbId(requestedUserId))))
    );

    if (!shouldSyncLinkedSystemUser) {
      return res.json({
        success: true,
        employee: savedEmployee,
        linkedUserId: null,
        persistedInPocketBase: Boolean(savedEmployee?.id || profileSyncOnly),
        authMode,
      });
    }

    let linkedUserId = requestedUserId && isPbId(requestedUserId) ? requestedUserId : '';

    let matchedPbUser: any = null;
    if (linkedUserId) {
      const directPbUser = await pbRequest<any>(
        `/api/collections/users/records/${encodeURIComponent(linkedUserId)}`,
        { token: effectiveToken }
      ).catch(() => ({ ok: false, data: null }));
      if (directPbUser.ok && directPbUser.data?.id) {
        matchedPbUser = directPbUser.data;
      }
    }
    if (!matchedPbUser && cleanEmail) {
      const pbUsers = await pbListCollection<any>('users', effectiveToken, {
        filter: `email="${escapePbFilter(cleanEmail)}"`,
        perPage: '5',
      }).catch(() => []);
      matchedPbUser = pbUsers.find(
        (u: any) => String(u?.email || '').trim().toLowerCase() === cleanEmail
      );
      if (matchedPbUser?.id) {
        linkedUserId = String(matchedPbUser.id);
      }
    }

    const targetCurrentlySuperAdmin = Boolean(
      matchedPbUser?.is_super_admin ||
        String(matchedPbUser?.role || '').toLowerCase() === 'super_admin' ||
        cleanEmail === 'infosightug@gmail.com'
    );
    const canPropagateRoleToLinkedUser = Boolean(
      canSyncProfileDetails &&
        actorRole.isSuperAdmin &&
        explicitRoleMeta
    );

    const userSyncPatch: Record<string, any> = {};
    if (sanitizedPayload.full_name) {
      userSyncPatch.name = String(sanitizedPayload.full_name).trim();
      userSyncPatch.full_name = String(sanitizedPayload.full_name).trim();
    }
    if (sanitizedPayload.phone_number !== undefined) {
      userSyncPatch.phone = sanitizedPayload.phone_number || '';
    }
    if (sanitizedPayload.date_of_birth !== undefined) {
      userSyncPatch.date_of_birth = sanitizedPayload.date_of_birth;
      userSyncPatch.birth_date = sanitizedPayload.date_of_birth;
    }
    if (finalEmpId && isPbId(finalEmpId)) {
      userSyncPatch.employee_id = finalEmpId;
    }
    if (canSyncProfileDetails) {
      const syncedRoleTitle = sanitizeRoleValueServer(sanitizedPayload.role_title);
      if (canPropagateRoleToLinkedUser && explicitRoleMeta) {
        userSyncPatch.role = sanitizedPayload.role;
        userSyncPatch.role_id = sanitizedPayload.role_id;
        userSyncPatch.role_title = syncedRoleTitle || explicitRoleMeta.roleTitle;
        userSyncPatch.is_super_admin = Boolean(explicitRoleMeta.isSuperAdmin);
        userSyncPatch.is_branch_admin = Boolean(explicitRoleMeta.isBranchAdmin);
      } else if (syncedRoleTitle) {
        userSyncPatch.role_title = syncedRoleTitle;
      }
      if (explicitBranchMeta) {
        userSyncPatch.branch_id = explicitBranchMeta.id;
        userSyncPatch.branch_name = explicitBranchMeta.name;
      }
      if (sanitizedPayload.status) {
        userSyncPatch.is_suspended = String(sanitizedPayload.status).trim().toLowerCase() === 'inactive';
      }
    }
    if (canSyncApproverFlags) {
      if (resolvedCanApproveForSave !== undefined) {
        userSyncPatch.can_approve_leave = resolvedCanApproveForSave;
      }
      if (sanitizedPayload.is_level1_approver !== undefined) {
        userSyncPatch.is_level1_approver = Boolean(sanitizedPayload.is_level1_approver);
      }
      if (sanitizedPayload.is_level2_approver !== undefined) {
        userSyncPatch.is_level2_approver = Boolean(sanitizedPayload.is_level2_approver);
      }
      if (sanitizedPayload.is_final_approver !== undefined) {
        userSyncPatch.is_final_approver = Boolean(sanitizedPayload.is_final_approver);
      }
    }

    if (linkedUserId && Object.keys(userSyncPatch).length > 0 && effectiveToken) {
      await pbPatchUserWithFallback(linkedUserId, effectiveToken, userSyncPatch).catch(() => null);
    }

    // Update (or insert if missing) matching entry in central db.users so /api/profiles reflects the latest flags & Employee Directory update immediately
    try {
      const db = readDatabase();
      if (!Array.isArray(db.users)) {
        db.users = [];
      }
      if (linkedUserId || cleanEmail) {
        const idx = db.users.findIndex(
          (u: any) =>
            (linkedUserId && String(u?.id || '').trim() === linkedUserId) ||
            (cleanEmail && String(u?.email || '').trim().toLowerCase() === cleanEmail)
        );
        if (idx >= 0) {
          const prevUser = db.users[idx] as any;
          const bMeta =
            canSyncProfileDetails && explicitBranchMeta ? explicitBranchMeta : null;
          const syncedRoleTitle = sanitizeRoleValueServer(sanitizedPayload.role_title);
          const canPropagateDbRole = Boolean(
            canSyncProfileDetails && actorRole.isSuperAdmin && explicitRoleMeta
          );
          db.users[idx] = {
            ...prevUser,
            ...(sanitizedPayload.full_name ? { name: String(sanitizedPayload.full_name).trim(), full_name: String(sanitizedPayload.full_name).trim() } : {}),
            ...(sanitizedPayload.phone_number !== undefined ? { phone: sanitizedPayload.phone_number || '' } : {}),
            ...(sanitizedPayload.date_of_birth !== undefined
              ? { date_of_birth: sanitizedPayload.date_of_birth, dateOfBirth: sanitizedPayload.date_of_birth }
              : {}),
            ...(finalEmpId ? { employeeId: finalEmpId, employee_id: finalEmpId } : {}),
            ...(canPropagateDbRole && explicitRoleMeta
              ? {
                  role: sanitizedPayload.role,
                  roleId: sanitizedPayload.role_id,
                  role_id: sanitizedPayload.role_id,
                  roleTitle: syncedRoleTitle || explicitRoleMeta.roleTitle,
                  role_title: syncedRoleTitle || explicitRoleMeta.roleTitle,
                  jobTitle: syncedRoleTitle || explicitRoleMeta.roleTitle,
                  job_title: syncedRoleTitle || explicitRoleMeta.roleTitle,
                  isSuperAdmin: Boolean(explicitRoleMeta.isSuperAdmin),
                  isBranchAdmin: Boolean(explicitRoleMeta.isBranchAdmin),
                }
              : canSyncProfileDetails && syncedRoleTitle
              ? {
                  roleTitle: syncedRoleTitle,
                  role_title: syncedRoleTitle,
                  jobTitle: syncedRoleTitle,
                  job_title: syncedRoleTitle,
                }
              : {}),
            ...(bMeta
              ? { branchId: bMeta.id, branch_id: bMeta.id, branchName: bMeta.name, branch_name: bMeta.name }
              : {}),
            ...(canSyncProfileDetails && (sanitizedPayload.status || sanitizedPayload.is_active !== undefined)
              ? (() => {
                  const statusLower = String(sanitizedPayload.status || '').trim().toLowerCase();
                  const isDeactivated =
                    sanitizedPayload.is_active === false ||
                    statusLower === 'inactive' ||
                    statusLower === 'terminated';
                  return {
                    isSuspended: isDeactivated,
                    is_suspended: isDeactivated,
                    status: isDeactivated ? 'Inactive' : 'Active',
                    isActive: !isDeactivated,
                    is_active: !isDeactivated,
                  };
                })()
              : {}),
            ...(canSyncApproverFlags && resolvedCanApproveForSave !== undefined
              ? { canApproveLeave: resolvedCanApproveForSave, can_approve_leave: resolvedCanApproveForSave }
              : {}),
            ...(canSyncApproverFlags && sanitizedPayload.is_level1_approver !== undefined
              ? { isLevel1Approver: Boolean(sanitizedPayload.is_level1_approver), is_level1_approver: Boolean(sanitizedPayload.is_level1_approver) }
              : {}),
            ...(canSyncApproverFlags && sanitizedPayload.is_level2_approver !== undefined
              ? { isLevel2Approver: Boolean(sanitizedPayload.is_level2_approver), is_level2_approver: Boolean(sanitizedPayload.is_level2_approver) }
              : {}),
            ...(canSyncApproverFlags && sanitizedPayload.is_final_approver !== undefined
              ? { isFinalApprover: Boolean(sanitizedPayload.is_final_approver), is_final_approver: Boolean(sanitizedPayload.is_final_approver) }
              : {}),
            ...(hasExplicitApproverFlags ? { approverFlagsUpdatedAt: nowIso } : {}),
            updatedAt: nowIso,
          };
          writeDatabase(db);
        } else if (cleanEmail) {
          const bMeta =
            explicitBranchMeta ||
            resolveCanonicalBranch(req.body?.branchId, undefined);
          const inferredRole =
            explicitRoleMeta ||
            resolveCanonicalRole(
              sanitizedPayload.role_id || req.body?.roleId || sanitizedPayload.role,
              sanitizedPayload.role_title,
              undefined,
              cleanEmail
            );
          const finalRoleTitle = String(
            sanitizedPayload.role_title || inferredRole.roleTitle
          ).trim();
          db.users.push({
            id: linkedUserId || finalEmpId || randomUUID(),
            email: cleanEmail,
            name: String(sanitizedPayload.full_name || cleanEmail.split('@')[0]).trim(),
            full_name: String(sanitizedPayload.full_name || cleanEmail.split('@')[0]).trim(),
            phone: sanitizedPayload.phone_number || '',
            role: sanitizedPayload.role || inferredRole.role,
            roleId: sanitizedPayload.role_id || inferredRole.roleId,
            role_id: sanitizedPayload.role_id || inferredRole.roleId,
            roleTitle: finalRoleTitle,
            role_title: finalRoleTitle,
            jobTitle: finalRoleTitle,
            job_title: finalRoleTitle,
            branchId: bMeta.id,
            branch_id: bMeta.id,
            branchName: bMeta.name,
            branch_name: bMeta.name,
            isSuperAdmin: inferredRole.isSuperAdmin,
            isBranchAdmin: inferredRole.isBranchAdmin,
            isSuspended: String(sanitizedPayload.status || '').trim().toLowerCase() === 'inactive',
            is_suspended: String(sanitizedPayload.status || '').trim().toLowerCase() === 'inactive',
            ...(finalEmpId ? { employeeId: finalEmpId, employee_id: finalEmpId } : {}),
            ...(sanitizedPayload.date_of_birth !== undefined
              ? { date_of_birth: sanitizedPayload.date_of_birth, dateOfBirth: sanitizedPayload.date_of_birth }
              : {}),
            ...(canSyncApproverFlags && resolvedCanApproveForSave !== undefined
              ? { canApproveLeave: resolvedCanApproveForSave, can_approve_leave: resolvedCanApproveForSave }
              : {}),
            ...(canSyncApproverFlags && sanitizedPayload.is_level1_approver !== undefined
              ? { isLevel1Approver: Boolean(sanitizedPayload.is_level1_approver), is_level1_approver: Boolean(sanitizedPayload.is_level1_approver) }
              : {}),
            ...(canSyncApproverFlags && sanitizedPayload.is_level2_approver !== undefined
              ? { isLevel2Approver: Boolean(sanitizedPayload.is_level2_approver), is_level2_approver: Boolean(sanitizedPayload.is_level2_approver) }
              : {}),
            ...(canSyncApproverFlags && sanitizedPayload.is_final_approver !== undefined
              ? { isFinalApprover: Boolean(sanitizedPayload.is_final_approver), is_final_approver: Boolean(sanitizedPayload.is_final_approver) }
              : {}),
            ...(hasExplicitApproverFlags ? { approverFlagsUpdatedAt: nowIso } : {}),
            updatedAt: nowIso,
          } as any);
          writeDatabase(db);
        }
      }
    } catch {
      // non-fatal central db sync
    }

    return res.json({
      success: true,
      employee: savedEmployee,
      linkedUserId: linkedUserId || null,
      persistedInPocketBase: Boolean(savedEmployee?.id || profileSyncOnly),
      authMode,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to save employee record.',
    });
  }
});

// ============================================================================
// SESSION MANAGEMENT & LOGIN METADATA AUDIT ENDPOINTS
// ============================================================================

const SESSION_ID_REGEX = /^[a-zA-Z0-9._:@-]{1,128}$/;

function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  let rawIp = '';

  if (Array.isArray(forwarded) && forwarded.length > 0) {
    rawIp = String(forwarded[0] || '').split(',')[0].trim();
  } else if (typeof forwarded === 'string' && forwarded.trim()) {
    rawIp = forwarded.split(',')[0].trim();
  } else if (typeof req.headers['x-real-ip'] === 'string' && req.headers['x-real-ip'].trim()) {
    rawIp = req.headers['x-real-ip'].trim();
  } else {
    rawIp = String(req.socket?.remoteAddress || req.ip || '').trim();
  }

  if (rawIp.startsWith('::ffff:')) {
    rawIp = rawIp.slice(7);
  }
  if (rawIp === '::1') {
    rawIp = '127.0.0.1';
  }

  const sanitized = rawIp.replace(/[^0-9a-fA-F:., ]/g, '').slice(0, 64).trim();
  return sanitized || 'Unknown IP';
}

function parseUserAgentDeviceInfo(rawUa: string): {
  browser: string;
  os: string;
  deviceType: 'Desktop' | 'Mobile' | 'Tablet' | 'Unknown';
  deviceLabel: string;
  userAgent: string;
} {
  const ua = String(rawUa || '').trim().slice(0, 360);
  const lower = ua.toLowerCase();

  if (!ua) {
    return {
      browser: 'Unknown Browser',
      os: 'Unknown OS',
      deviceType: 'Unknown',
      deviceLabel: 'Unknown Device',
      userAgent: '',
    };
  }

  // Safe substring-based browser detection (no catastrophic regex backtracking)
  let browser = 'Web Browser';
  if (lower.includes('edg/') || lower.includes('edga/') || lower.includes('edgios/')) {
    browser = 'Microsoft Edge';
  } else if (lower.includes('opr/') || lower.includes('opera')) {
    browser = 'Opera';
  } else if (lower.includes('firefox/') || lower.includes('fxios/')) {
    browser = 'Mozilla Firefox';
  } else if (lower.includes('samsungbrowser/')) {
    browser = 'Samsung Internet';
  } else if (lower.includes('chrome/') || lower.includes('crios/')) {
    browser = 'Google Chrome';
  } else if (lower.includes('safari/') && !lower.includes('chrome/')) {
    browser = 'Apple Safari';
  }

  // Safe substring-based OS detection
  let os = 'Unknown OS';
  if (lower.includes('windows nt 10.0') || lower.includes('windows nt 11.0')) {
    os = 'Windows 10/11';
  } else if (lower.includes('windows')) {
    os = 'Windows';
  } else if (lower.includes('ipad')) {
    os = 'iPadOS';
  } else if (lower.includes('iphone') || lower.includes('ios')) {
    os = 'iOS';
  } else if (lower.includes('android')) {
    os = 'Android';
  } else if (lower.includes('cros')) {
    os = 'ChromeOS';
  } else if (lower.includes('mac os x') || lower.includes('macintosh')) {
    os = 'macOS';
  } else if (lower.includes('linux')) {
    os = 'Linux';
  }

  // Device form-factor detection
  let deviceType: 'Desktop' | 'Mobile' | 'Tablet' | 'Unknown' = 'Desktop';
  if (lower.includes('ipad') || lower.includes('tablet') || (lower.includes('android') && !lower.includes('mobile'))) {
    deviceType = 'Tablet';
  } else if (lower.includes('mobi') || lower.includes('iphone') || lower.includes('android')) {
    deviceType = 'Mobile';
  } else if (os === 'Unknown OS' && browser === 'Web Browser') {
    deviceType = 'Unknown';
  }

  return {
    browser,
    os,
    deviceType,
    deviceLabel: `${browser} on ${os}`,
    userAgent: ua,
  };
}

interface VerifiedSessionCaller {
  verified: boolean;
  userId: string;
  email: string;
  name: string;
  role: string;
  roleTitle: string;
  branch: string;
  isSuperAdmin: boolean;
  isAdmin: boolean;
  isPilotTester: boolean;
  canAccessSessionMonitor: boolean;
  isSuspended: boolean;
}

async function resolveVerifiedSessionCaller(req: Request): Promise<VerifiedSessionCaller | null> {
  const bearerToken = extractBearerToken(req);

  let verifiedEmail = '';
  let verifiedUserId = '';
  let pbUser: any = null;

  // 1. Prefer verified PocketBase auth token when provided
  if (bearerToken) {
    try {
      pbUser = await pbVerifyUserToken(bearerToken);
      if (pbUser) {
        verifiedUserId = String(pbUser.id || '').trim();
        verifiedEmail = String(pbUser.email || '').trim().toLowerCase();
      }
    } catch {
      // Fall through to directory lookup
    }
  }

  // 2. Identity lookup from central firm database directory
  const headerEmail = String(req.headers['x-user-email'] || '').trim().toLowerCase();
  const headerUserId = String(req.headers['x-user-id'] || '').trim();
  const lookupEmail = verifiedEmail || headerEmail;
  const lookupId = verifiedUserId || headerUserId;

  if (!lookupEmail && !lookupId) {
    return null;
  }

  const db = readDatabase();
  const dbUser: any = (db.users || []).find(
    (u: any) =>
      (lookupEmail && String(u?.email || '').trim().toLowerCase() === lookupEmail) ||
      (lookupId && String(u?.id || '').trim() === lookupId)
  );

  const hasAuthoritativeRecord = Boolean(verifiedEmail || verifiedUserId || pbUser || dbUser);
  if (!hasAuthoritativeRecord) {
    return null;
  }

  const isSuspended = Boolean(pbUser?.is_suspended || dbUser?.isSuspended || dbUser?.is_suspended);
  if (isSuspended) {
    return null;
  }

  const canonicalEmail = String(verifiedEmail || pbUser?.email || dbUser?.email || '')
    .trim()
    .toLowerCase();
  const canonicalId = String(verifiedUserId || pbUser?.id || dbUser?.id || canonicalEmail).trim();
  const canonicalName = String(
    pbUser?.full_name ||
      pbUser?.name ||
      dbUser?.name ||
      canonicalEmail.split('@')[0] ||
      'Firm Staff'
  ).trim();

  // Derive roles strictly from authoritative database/directory records — never from client-supplied headers
  const sbProfile = pbUser;
  const sbFirmUser: any = null;
  const tokenDisplayName = '';

  // Derive roles strictly from authoritative database/directory records — never from client-supplied headers
  const canonicalRole = String(
    sbProfile?.role || sbFirmUser?.role || dbUser?.role || 'staff'
  )
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const canonicalRoleId = String(
    sbProfile?.role_id || sbFirmUser?.role_id || dbUser?.roleId || dbUser?.role_id || ''
  )
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const canonicalRoleTitle = String(
    sbProfile?.role_title || sbFirmUser?.role_title || dbUser?.roleTitle || dbUser?.role_title || canonicalRole
  ).trim();
  const canonicalBranch = String(
    sbProfile?.branch_name ||
      sbProfile?.branch ||
      sbFirmUser?.branch_name ||
      dbUser?.branchName ||
      dbUser?.branch ||
      'Kampala Central (Head Office)'
  ).trim();

  const emailPrefix = canonicalEmail.split('@')[0] || '';
  const isManagingPartner = Boolean(
    canonicalEmail === 'charlesmuhumuza@mkadvocates.ug' ||
      canonicalRole === 'managing_partner' ||
      canonicalRoleId === 'role_managing_partner' ||
      canonicalRoleTitle.toLowerCase() === 'managing partner'
  );
  const isSuperAdmin = Boolean(
    !isManagingPartner &&
      (canonicalEmail === 'infosightug@gmail.com' ||
        canonicalRole === 'super_admin' ||
        canonicalRole === 'superadmin' ||
        canonicalRoleId === 'role_super_admin' ||
        canonicalRoleId === 'super_admin' ||
        ((sbProfile?.is_super_admin === true ||
          sbFirmUser?.is_super_admin === true ||
          dbUser?.isSuperAdmin === true ||
          dbUser?.is_super_admin === true) &&
          canonicalRole !== 'partner'))
  );
  const isAdmin = Boolean(
    isSuperAdmin ||
      isManagingPartner ||
      sbProfile?.is_branch_admin === true ||
      sbFirmUser?.is_branch_admin === true ||
      dbUser?.isBranchAdmin === true ||
      canonicalRole === 'managing_partner' ||
      canonicalRole === 'partner' ||
      canonicalRole === 'admin' ||
      canonicalRole === 'branch_admin' ||
      canonicalRole === 'administrator' ||
      canonicalRoleId === 'role_managing_partner' ||
      canonicalRoleId === 'role_branch_admin'
  );
  const isPilotTester = Boolean(
    canonicalEmail === 'clerk.fortportal' ||
      emailPrefix === 'clerk.fortportal' ||
      canonicalEmail.startsWith('clerk.fortportal@') ||
      canonicalId.toLowerCase() === 'user-clerk-ftp'
  );

  return {
    verified: true,
    userId: canonicalId,
    email: canonicalEmail,
    name: canonicalName,
    role: canonicalRole,
    roleTitle: canonicalRoleTitle,
    branch: canonicalBranch,
    isSuperAdmin,
    isAdmin,
    isPilotTester,
    canAccessSessionMonitor: isSuperAdmin || isAdmin || isPilotTester,
    isSuspended: false,
  };
}

interface LoginSessionRecordInput {
  sessionId?: string;
  userId: string;
  userName: string;
  userEmail: string;
  userRole: string;
  branch: string;
}

async function recordLoginSessionEvent(req: Request, input: LoginSessionRecordInput) {
  const nowIso = new Date().toISOString();
  const ipAddress = extractClientIp(req);
  const device = parseUserAgentDeviceInfo(String(req.headers['user-agent'] || ''));

  const requestedId = String(input.sessionId || '').trim();
  const sessionId =
    requestedId && SESSION_ID_REGEX.test(requestedId)
      ? requestedId
      : `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const cleanUserId = String(input.userId || '').trim().slice(0, 128) || 'unknown-user';
  const cleanUserName = String(input.userName || '').trim().slice(0, 120) || 'Firm Staff';
  const cleanUserEmail = String(input.userEmail || '').trim().toLowerCase().slice(0, 160);
  const cleanUserRole = String(input.userRole || '').trim().slice(0, 80) || 'Staff';
  const cleanBranch = String(input.branch || '').trim().slice(0, 120) || 'Kampala Central (Head Office)';

  const db = readDatabase();
  const existingSessions: any[] = Array.isArray(db.loginSessions) ? [...db.loginSessions] : [];
  let effectiveSessionId = sessionId;
  let existingIndex = existingSessions.findIndex((s: any) => String(s?.id || '') === effectiveSessionId);

  // Prevent cross-user session overwrite if a requested sessionId belongs to a different user
  if (existingIndex >= 0) {
    const existingOwnerEmail = String(existingSessions[existingIndex]?.userEmail || '').trim().toLowerCase();
    const existingOwnerId = String(existingSessions[existingIndex]?.userId || '').trim();
    const sameOwner =
      (cleanUserEmail && existingOwnerEmail && existingOwnerEmail === cleanUserEmail) ||
      (cleanUserId && existingOwnerId && existingOwnerId === cleanUserId);
    if (!sameOwner) {
      effectiveSessionId = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      existingIndex = -1;
    }
  }

  const sessionRecord = {
    id: effectiveSessionId,
    userId: cleanUserId,
    userName: cleanUserName,
    userEmail: cleanUserEmail,
    userRole: cleanUserRole,
    branch: cleanBranch,
    ipAddress,
    deviceType: device.deviceType,
    browser: device.browser,
    os: device.os,
    deviceLabel: device.deviceLabel,
    userAgent: device.userAgent,
    loginAt: existingIndex >= 0 && existingSessions[existingIndex]?.loginAt ? existingSessions[existingIndex].loginAt : nowIso,
    lastActiveAt: nowIso,
    status: existingIndex >= 0 && existingSessions[existingIndex]?.status === 'Revoked' ? 'Revoked' : 'Active',
    source: 'central_db',
  };

  if (existingIndex >= 0) {
    existingSessions[existingIndex] = { ...existingSessions[existingIndex], ...sessionRecord };
  } else {
    existingSessions.unshift(sessionRecord);
  }

  db.loginSessions = existingSessions.slice(0, 500);
  writeDatabase(db);

  return sessionRecord;
}

// Record authenticated user's current login session (server resolves real IP & User-Agent)
app.post('/api/security/sessions/record', async (req: Request, res: Response) => {
  try {
    const caller = await resolveVerifiedSessionCaller(req);
    if (!caller) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to record session metadata.',
      });
    }

    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : undefined;
    const session = await recordLoginSessionEvent(req, {
      sessionId,
      userId: caller.userId,
      userName: caller.name,
      userEmail: caller.email,
      userRole: caller.roleTitle || caller.role,
      branch: caller.branch,
    });

    return res.json({
      success: true,
      session,
    });
  } catch (err: any) {
    console.error('[/api/security/sessions/record] Error:', err);
    return res.status(500).json({
      success: false,
      error: 'Unable to record login session metadata.',
    });
  }
});

// Query database for user login metadata (IP address, timestamp, device info)
app.get('/api/security/sessions', async (req: Request, res: Response) => {
  try {
    const caller = await resolveVerifiedSessionCaller(req);
    if (!caller) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to access session metadata.',
      });
    }
    if (!caller.canAccessSessionMonitor) {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Insufficient permissions to view Session Management records.',
      });
    }

    const sourcesChecked: string[] = [];
    const sessionMap = new Map<string, any>();
    const revokedIds = new Set<string>();

    const upsertMerged = (rec: any) => {
      if (!rec?.id) return;
      const key = String(rec.id);
      const prev = sessionMap.get(key);
      if (!prev) {
        sessionMap.set(key, rec);
        return;
      }
      const mergedStatus =
        prev.status === 'Revoked' || rec.status === 'Revoked'
          ? 'Revoked'
          : rec.status || prev.status || 'Active';
      sessionMap.set(key, {
        ...prev,
        ...rec,
        ipAddress: rec.ipAddress && rec.ipAddress !== 'Unknown IP' ? rec.ipAddress : prev.ipAddress,
        deviceLabel:
          rec.deviceLabel && rec.deviceLabel !== 'Unknown Device' ? rec.deviceLabel : prev.deviceLabel,
        userAgent: rec.userAgent || prev.userAgent,
        loginAt: prev.loginAt && rec.loginAt ? (prev.loginAt < rec.loginAt ? prev.loginAt : rec.loginAt) : rec.loginAt || prev.loginAt,
        lastActiveAt:
          prev.lastActiveAt && rec.lastActiveAt
            ? prev.lastActiveAt > rec.lastActiveAt
              ? prev.lastActiveAt
              : rec.lastActiveAt
            : rec.lastActiveAt || prev.lastActiveAt,
        status: mergedStatus,
      });
    };

    // Central database loginSessions
    const db = readDatabase();
    sourcesChecked.push('firm_database.loginSessions');
    if (Array.isArray(db.loginSessions)) {
      db.loginSessions.forEach((row: any) => {
        if (!row?.id) return;
        if (row.status === 'Revoked') revokedIds.add(String(row.id));
        upsertMerged({
          id: String(row.id),
          userId: String(row.userId || ''),
          userName: String(row.userName || 'Firm Staff'),
          userEmail: String(row.userEmail || ''),
          userRole: String(row.userRole || 'Staff'),
          branch: String(row.branch || 'Kampala Central (Head Office)'),
          ipAddress: String(row.ipAddress || 'Unknown IP'),
          deviceType: row.deviceType || 'Unknown',
          browser: String(row.browser || 'Unknown Browser'),
          os: String(row.os || 'Unknown OS'),
          deviceLabel: String(row.deviceLabel || 'Unknown Device'),
          userAgent: String(row.userAgent || ''),
          loginAt: String(row.loginAt || row.lastActiveAt || new Date().toISOString()),
          lastActiveAt: String(row.lastActiveAt || row.loginAt || new Date().toISOString()),
          status: row.status === 'Revoked' ? 'Revoked' : row.status === 'Ended' ? 'Ended' : 'Active',
          source: 'Central Database',
        });
      });
    }

    const sessions = Array.from(sessionMap.values())
      .map((s) => (revokedIds.has(String(s.id)) ? { ...s, status: 'Revoked' } : s))
      .sort((a, b) => new Date(b.loginAt || 0).getTime() - new Date(a.loginAt || 0).getTime());

    return res.json({
      success: true,
      sessions,
      sourcesChecked,
      serverTimestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('[/api/security/sessions] Error:', err);
    return res.status(500).json({
      success: false,
      sessions: [],
      sourcesChecked: [],
      error: 'Unable to query login session records.',
    });
  }
});

// Revoke an active user session (Admin / Super Admin only)
app.post('/api/security/sessions/:id/revoke', async (req: Request, res: Response) => {
  try {
    const caller = await resolveVerifiedSessionCaller(req);
    if (!caller) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to revoke sessions.',
      });
    }
    if (!caller.isAdmin && !caller.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Only Administrators or Managing Partners can revoke user sessions.',
      });
    }

    const targetSessionId = String(req.params.id || '').trim();
    if (!targetSessionId || !SESSION_ID_REGEX.test(targetSessionId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid session identifier.',
      });
    }

    const nowIso = new Date().toISOString();
    const db = readDatabase();
    const sessions: any[] = Array.isArray(db.loginSessions) ? [...db.loginSessions] : [];
    const idx = sessions.findIndex((s: any) => String(s?.id || '') === targetSessionId);
    if (idx >= 0) {
      sessions[idx] = {
        ...sessions[idx],
        status: 'Revoked',
        revokedAt: nowIso,
        revokedBy: caller.email || caller.name,
      };
      db.loginSessions = sessions;
      writeDatabase(db);
    }

    const bearerToken = extractBearerToken(req);
    if (bearerToken && !knownMissingPbCollections.has('audit_logs')) {
      const auditRes = await pbRequest('/api/collections/audit_logs/records', {
        method: 'POST',
        token: bearerToken,
        body: {
          case_id: null,
          case_number: null,
          action: 'SESSION_REVOKED',
          performed_by: caller.name,
          user_id: caller.userId || null,
          user_email: caller.email || null,
          user_role: caller.roleTitle || caller.role,
          branch: caller.branch,
          changes: {
            session_id: targetSessionId,
            revoked_at: nowIso,
            revoked_by: caller.email || caller.name,
            actor_ip: extractClientIp(req),
          },
        },
      }).catch(() => null);
      if (auditRes && (auditRes.status === 404 || String(auditRes.error || '').toLowerCase().includes('missing collection context'))) {
        knownMissingPbCollections.add('audit_logs');
      }
    }

    return res.json({
      success: true,
      sessionId: targetSessionId,
      status: 'Revoked',
      revokedAt: nowIso,
    });
  } catch (err: any) {
    console.error('[/api/security/sessions/:id/revoke] Error:', err);
    return res.status(500).json({
      success: false,
      error: 'Unable to revoke the selected session.',
    });
  }
});

// One-click Central Database Backup Download
app.get('/api/database/backup', async (req: Request, res: Response) => {
  const db = readDatabase();
  const actor = await resolveVerifiedServerActor(req, db);
  if (!actor) {
    return res.status(401).json({ success: false, error: 'Authentication required.' });
  }
  if (!actor.isSuperAdmin) {
    return res.status(403).json({ success: false, error: 'Forbidden: Only Super Admin can download central database backups.' });
  }
  const dateStr = new Date().toISOString().split('T')[0];
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename=mk_firm_central_backup_${dateStr}.json`);
  res.send(JSON.stringify(db, null, 2));
});

// Download Supabase RLS Policies Migration Script
app.get(['/supabase_rls_policies.sql', '/api/supabase_rls_policies.sql'], (req: Request, res: Response) => {
  const filePath = path.resolve(__dirname, 'public/supabase_rls_policies.sql');
  if (fs.existsSync(filePath)) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="supabase_rls_policies.sql"');
    res.sendFile(filePath);
  } else {
    res.status(404).send('RLS SQL file not found');
  }
});

// Download MySQL Database Schema Dump
app.get(['/mk_advocates_database.sql', '/api/mk_advocates_database.sql'], (req: Request, res: Response) => {
  const filePath = path.resolve(__dirname, 'public/mk_advocates_database.sql');
  if (fs.existsSync(filePath)) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="mk_advocates_database.sql"');
    res.sendFile(filePath);
  } else {
    res.status(404).send('SQL file not found');
  }
});

// Download/view cPanel db_config.php
app.get(['/api/db_config.php', '/db_config.php'], (req: Request, res: Response) => {
  const filePath = path.resolve(__dirname, 'public/api/db_config.php');
  if (fs.existsSync(filePath)) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="db_config.php"');
    res.sendFile(filePath);
  } else {
    res.status(404).send('db_config.php not found');
  }
});

// Download/view cPanel index.php API router
app.get('/api/cpanel_index.php', (req: Request, res: Response) => {
  const filePath = path.resolve(__dirname, 'public/api/index.php');
  if (fs.existsSync(filePath)) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="index.php"');
    res.sendFile(filePath);
  } else {
    res.status(404).send('index.php not found');
  }
});

// Search engine & AI crawler indexing disallow (Disallow: /)
app.get('/robots.txt', (_req: Request, res: Response) => {
  const robotsTxt = [
    'User-agent: *',
    'Disallow: /',
    '',
    'User-agent: Google-Extended',
    'Disallow: /',
    '',
    'User-agent: GPTBot',
    'Disallow: /',
    '',
    'User-agent: ChatGPT-User',
    'Disallow: /',
    '',
    'User-agent: ClaudeBot',
    'Disallow: /',
    '',
    'User-agent: anthropic-ai',
    'Disallow: /',
    '',
    'User-agent: CCBot',
    'Disallow: /',
    '',
    'User-agent: Bytespider',
    'Disallow: /',
    '',
    'User-agent: PerplexityBot',
    'Disallow: /',
    '',
    'User-agent: Applebot-Extended',
    'Disallow: /',
    '',
    'User-agent: Diffbot',
    'Disallow: /',
    '',
    'User-agent: FacebookBot',
    'Disallow: /',
    '',
    'User-agent: Scrapy',
    'Disallow: /',
    '',
    'User-agent: omgilibot',
    'Disallow: /',
    '',
    'User-agent: cohere-ai',
    'Disallow: /',
  ].join('\n');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.send(robotsTxt);
});

// =============================================================================
// MK eRequisition API — Authoritative Server-Side Validation & Total Computation
// =============================================================================
const ALLOWED_FEE_NOTE_STATUSES = new Set([
  'Fully Paid',
  'Partially Paid',
  'Unpaid',
  'Not Applicable',
]);

function normalizeServerRequisitionStatus(raw: unknown): 'Pending Approval' | 'Approved' | 'Declined' | 'Canceled' {
  const val = String(raw || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  if (val === 'approved') return 'Approved';
  if (val === 'declined' || val === 'denied' || val === 'rejected') return 'Declined';
  if (val === 'canceled' || val === 'cancelled' || val === 'withdrawn') return 'Canceled';
  return 'Pending Approval';
}

function validateAndSanitizeBudgetRows(rawRows: unknown): {
  ok: boolean;
  rows: Array<{ id: string; content: string; standardItems: string; amount: number }>;
  totalAmount: number;
  error?: string;
} {
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    return { ok: false, rows: [], totalAmount: 0, error: 'At least one Budget details row is required.' };
  }
  if (rawRows.length > 100) {
    return { ok: false, rows: [], totalAmount: 0, error: 'Too many Budget details rows (max 100).' };
  }

  const sanitized: Array<{ id: string; content: string; standardItems: string; amount: number }> = [];
  let sum = 0;

  for (let i = 0; i < rawRows.length; i += 1) {
    const row = rawRows[i] as any;
    const rawAmount = typeof row?.amount === 'number'
      ? row.amount
      : Number(String(row?.amount ?? '').replace(/,/g, '').trim());

    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return {
        ok: false,
        rows: [],
        totalAmount: 0,
        error: `Budget row ${i + 1} must have a positive Amount in UGX.`,
      };
    }

    const roundedAmount = Math.round(rawAmount * 100) / 100;
    sum += roundedAmount;

    sanitized.push({
      id: String(row?.id || `row-${i + 1}-${randomUUID().slice(0, 6)}`).slice(0, 64),
      content: String(row?.content ?? '').trim().slice(0, 300),
      standardItems: String(row?.standardItems ?? row?.standard_items ?? '').trim().slice(0, 300),
      amount: roundedAmount,
    });
  }

  const totalAmount = Math.round(sum * 100) / 100;
  return { ok: true, rows: sanitized, totalAmount };
}

function generateServerReqReferenceCode(existing: any[]): string {
  const year = new Date().getFullYear();
  let maxNum = 0;
  existing.forEach((item) => {
    const match = String(item?.referenceCode || '').match(/REQ-\d{4}-(\d+)/i);
    if (match) {
      const parsed = parseInt(match[1], 10);
      if (!isNaN(parsed) && parsed > maxNum) maxNum = parsed;
    }
  });
  return `REQ-${year}-${String(maxNum + 1).padStart(3, '0')}`;
}

function isFinanceAdminRequisitionRoleServer(val: unknown): boolean {
  const clean = String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^role\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;
  const tokens = new Set(clean.split(' '));
  if (!tokens.has('finance')) return false;
  return tokens.has('assistant') || tokens.has('admin') || tokens.has('administration');
}

function isRequisitionSuperAdminParityRoleServer(val: unknown): boolean {
  if (isFinanceAdminRequisitionRoleServer(val)) return true;
  const clean = String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^role\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;
  if (
    clean === 'super admin' ||
    clean === 'superadmin' ||
    clean === 'system admin' ||
    clean === 'managing partner'
  ) {
    return true;
  }
  const tokens = new Set(clean.split(' '));
  return (tokens.has('managing') && tokens.has('partner')) || (tokens.has('super') && tokens.has('admin'));
}

function isApproverActor(actor: ReturnType<typeof resolveRequestActor>): boolean {
  if (!actor.hasActor) return true;
  if (actor.isSuperAdmin) return true;
  const role = String(actor.role || '').toLowerCase();
  const roleId = String(actor.roleId || '').toLowerCase();
  if (
    isRequisitionSuperAdminParityRoleServer(actor.role) ||
    isRequisitionSuperAdminParityRoleServer(actor.roleId) ||
    isRequisitionSuperAdminParityRoleServer((actor as any).roleTitle)
  ) {
    return true;
  }
  return (
    role === 'managing_partner' ||
    role === 'super_admin' ||
    role === 'superadmin' ||
    role === 'partner' ||
    role === 'admin' ||
    role === 'branch_admin' ||
    role === 'administration_finance' ||
    role === 'admin_finance_assistant' ||
    role === 'finance_assistant' ||
    roleId === 'role-super-admin' ||
    roleId === 'role-superadmin' ||
    roleId === 'role-managing-partner' ||
    roleId === 'role-partner' ||
    roleId === 'role-admin' ||
    roleId === 'role-administration-finance' ||
    roleId === 'role-admin-finance-assistant' ||
    roleId === 'role-finance-assistant' ||
    roleId === 'role-finance'
  );
}

function normalizePbRelayName(val: unknown): string {
  return String(val || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizePbRelayRole(val: unknown): string {
  return String(val || '')
    .toLowerCase()
    .replace(/^role[-_ ]+/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function parsePbRelayNotesMeta(notes: unknown): Record<string, any> | null {
  if (!notes) return null;
  if (typeof notes === 'object') return notes as Record<string, any>;
  const raw = String(notes || '').trim();
  if (!raw) return null;
  const decoded = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .trim();
  for (const candidate of [raw, decoded]) {
    if (!candidate) continue;
    if (candidate.startsWith('{') && candidate.endsWith('}')) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch {
        // continue
      }
    }
    const idx = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (idx !== -1 && last > idx) {
      try {
        const parsed = JSON.parse(candidate.slice(idx, last + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch {
        // continue
      }
    }
  }
  return null;
}

function getPbRelayRecordUpdatedMs(rec: any): number {
  const raw = rec?.updated || rec?.updatedAt || rec?.updated_at || rec?.created || rec?.createdAt || '';
  const ms = Date.parse(String(raw || ''));
  return Number.isFinite(ms) ? ms : 0;
}

function shouldReplacePbRelayRecord(existing: any, incoming: any): boolean {
  if (!existing) return true;
  if (!incoming) return false;
  const existingStatus = normalizeServerRequisitionStatus(
    existing?.status || existing?.stage || parsePbRelayNotesMeta(existing?.notes)?.stage
  );
  const incomingStatus = normalizeServerRequisitionStatus(
    incoming?.status || incoming?.stage || parsePbRelayNotesMeta(incoming?.notes)?.stage
  );
  const existingTerminal = existingStatus !== 'Pending Approval';
  const incomingTerminal = incomingStatus !== 'Pending Approval';
  if (incomingTerminal && !existingTerminal) return true;
  if (existingTerminal && !incomingTerminal) return false;
  return getPbRelayRecordUpdatedMs(incoming) >= getPbRelayRecordUpdatedMs(existing);
}

function hasBroadRequisitionRelayVisibility(
  pbUser: Record<string, any>,
  matchedDbUser?: Record<string, any> | null,
  db?: Record<string, any> | null,
  matchedPbEmployee?: Record<string, any> | null
): boolean {
  const emails = [pbUser?.email, matchedDbUser?.email, matchedPbEmployee?.email]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);
  if (emails.includes('infosightug@gmail.com')) return true;

  const boolFlags = [
    pbUser?.is_super_admin,
    pbUser?.isSuperAdmin,
    pbUser?.can_approve_leave,
    pbUser?.canApproveLeave,
    pbUser?.is_level1_approver,
    pbUser?.isLevel1Approver,
    pbUser?.is_level2_approver,
    pbUser?.isLevel2Approver,
    pbUser?.is_final_approver,
    pbUser?.isFinalApprover,
    pbUser?.is_branch_admin,
    pbUser?.isBranchAdmin,
    matchedDbUser?.isSuperAdmin,
    matchedDbUser?.is_super_admin,
    matchedDbUser?.canApproveLeave,
    matchedDbUser?.can_approve_leave,
    matchedDbUser?.isLevel1Approver,
    matchedDbUser?.isLevel2Approver,
    matchedDbUser?.isFinalApprover,
    matchedDbUser?.isBranchAdmin,
    matchedPbEmployee?.is_super_admin,
    matchedPbEmployee?.isSuperAdmin,
    matchedPbEmployee?.can_approve_leave,
    matchedPbEmployee?.is_level1_approver,
    matchedPbEmployee?.is_level2_approver,
    matchedPbEmployee?.is_final_approver,
    matchedPbEmployee?.is_branch_admin,
  ];
  if (boolFlags.some(Boolean)) return true;

  const rawRoleValues: unknown[] = [
    pbUser?.role,
    pbUser?.role_id,
    pbUser?.roleId,
    pbUser?.role_title,
    pbUser?.roleTitle,
    pbUser?.title,
    pbUser?.position,
    pbUser?.job_title,
    pbUser?.jobTitle,
    matchedDbUser?.role,
    matchedDbUser?.roleId,
    matchedDbUser?.role_id,
    matchedDbUser?.roleTitle,
    matchedDbUser?.role_title,
    matchedDbUser?.title,
    matchedDbUser?.position,
    matchedDbUser?.jobTitle,
    matchedDbUser?.job_title,
    matchedPbEmployee?.role,
    matchedPbEmployee?.role_id,
    matchedPbEmployee?.roleId,
    matchedPbEmployee?.role_title,
    matchedPbEmployee?.roleTitle,
    matchedPbEmployee?.title,
    matchedPbEmployee?.position,
    matchedPbEmployee?.job_title,
    matchedPbEmployee?.jobTitle,
  ];

  // Resolve any custom or system role name from db.roles if roleId is present
  const dbRoles = Array.isArray((db as any)?.roles) ? (db as any).roles : [];
  if (dbRoles.length > 0) {
    const candidateRoleIds = new Set(
      [
        pbUser?.role_id,
        pbUser?.roleId,
        matchedDbUser?.roleId,
        matchedDbUser?.role_id,
        matchedPbEmployee?.role_id,
        matchedPbEmployee?.roleId,
      ]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    if (candidateRoleIds.size > 0) {
      dbRoles.forEach((roleRec: any) => {
        const rid = String(roleRec?.id || '').trim().toLowerCase();
        if (rid && candidateRoleIds.has(rid)) {
          rawRoleValues.push(roleRec?.id, roleRec?.name, roleRec?.role, roleRec?.title);
        }
      });
    }
  }

  // Check linked local db.employees if present
  const dbEmployees = Array.isArray((db as any)?.employees) ? (db as any).employees : [];
  if (dbEmployees.length > 0) {
    const userIdSet = new Set(
      [pbUser?.id, pbUser?.employee_id, pbUser?.employeeId, matchedDbUser?.id, matchedDbUser?.employeeId]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    );
    dbEmployees.forEach((emp: any) => {
      const empEmail = String(emp?.email || '').trim().toLowerCase();
      const empIds = [emp?.id, emp?.user_id, emp?.userId, emp?.employee_id, emp?.employeeId]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      if (empIds.some((id) => userIdSet.has(id)) || (empEmail && emails.includes(empEmail))) {
        rawRoleValues.push(
          emp?.role,
          emp?.role_id,
          emp?.roleId,
          emp?.role_title,
          emp?.roleTitle,
          emp?.title,
          emp?.position,
          emp?.job_title,
          emp?.jobTitle
        );
      }
    });
  }

  if (rawRoleValues.some((v) => isRequisitionSuperAdminParityRoleServer(v))) {
    return true;
  }

  const roles = rawRoleValues.map((v) => normalizePbRelayRole(v)).filter(Boolean);

  const broadRoleSet = new Set([
    'super_admin',
    'superadmin',
    'system_admin',
    'managing_partner',
    'partner',
    'senior_partner',
    'admin',
    'branch_admin',
    'administration_finance',
    'administration_and_finance',
    'finance_administration',
    'finance_and_administration',
    'finance_admin',
    'admin_finance',
    'admin_finance_assistant',
    'admin_and_finance_assistant',
    'administration_and_finance_assistant',
    'finance_and_administration_assistant',
    'finance_administration_assistant',
    'finance_and_admin_assistant',
    'finance_admin_assistant',
    'finance_assistant',
    'finance',
    'approver',
  ]);
  return roles.some((r) => broadRoleSet.has(r) || r.includes('partner') || r.includes('super_admin'));
}

const PB_REQ_RELAY_CACHE_TTL_MS = 25_000;
const pbReqRelayUserCache = new Map<string, { user: any; expiresAt: number }>();
const pbReqRelayEmployeeCache = new Map<string, { employee: Record<string, any> | null; expiresAt: number }>();
let pbReqRelayWorkingQueryIdx = 0;

async function pbVerifyUserTokenForRequisitionRelay(token: string): Promise<any | null> {
  if (!token) return null;
  const now = Date.now();
  const cached = pbReqRelayUserCache.get(token);
  if (cached && cached.expiresAt > now) {
    return cached.user;
  }
  const user = await pbVerifyUserToken(token);
  if (user?.id) {
    if (pbReqRelayUserCache.size > 200) {
      const firstKey = pbReqRelayUserCache.keys().next().value;
      if (firstKey) pbReqRelayUserCache.delete(firstKey);
    }
    pbReqRelayUserCache.set(token, { user, expiresAt: now + PB_REQ_RELAY_CACHE_TTL_MS });
  }
  return user;
}

async function resolvePbEmployeeForRequisitionRelay(
  pbUser: Record<string, any>,
  pbAuthToken: string
): Promise<Record<string, any> | null> {
  const userId = String(pbUser?.id || '').trim();
  const email = String(pbUser?.email || '').trim().toLowerCase();
  const cacheKey = `${userId}|${email}`;
  const now = Date.now();
  const cached = pbReqRelayEmployeeCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.employee;
  }
  const clauses: string[] = [];
  if (userId) {
    const safeId = userId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    clauses.push(`user_id="${safeId}"`);
  }
  if (email) {
    const safeEmail = email.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    clauses.push(`email="${safeEmail}"`);
  }
  if (clauses.length === 0) return null;
  try {
    const filter = encodeURIComponent(clauses.join(' || '));
    const empRes = await pbRequest<any>(
      `/api/collections/employees/records?perPage=5&filter=${filter}`,
      { method: 'GET', token: pbAuthToken }
    );
    const employee =
      empRes.ok && Array.isArray(empRes.data?.items) && empRes.data.items.length > 0
        ? empRes.data.items[0]
        : null;
    if (pbReqRelayEmployeeCache.size > 200) {
      const firstKey = pbReqRelayEmployeeCache.keys().next().value;
      if (firstKey) pbReqRelayEmployeeCache.delete(firstKey);
    }
    pbReqRelayEmployeeCache.set(cacheKey, { employee, expiresAt: now + PB_REQ_RELAY_CACHE_TTL_MS });
    return employee;
  } catch {
    // non-blocking fallback
  }
  return null;
}

function pbRelayRecordVisibleToUser(
  raw: Record<string, any>,
  userIds: Set<string>,
  userEmails: Set<string>,
  userNames: Set<string>,
  userRoles: Set<string>
): boolean {
  const expand = raw?.expand && typeof raw.expand === 'object' ? raw.expand : {};
  const notesMeta = parsePbRelayNotesMeta(raw?.notes);

  const recordIds = new Set<string>();
  const recordEmails = new Set<string>();
  const recordNames = new Set<string>();
  const recordRoles = new Set<string>();

  const addId = (v: unknown) => {
    if (Array.isArray(v)) {
      v.forEach(addId);
      return;
    }
    if (v && typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      if (obj.id !== undefined) addId(obj.id);
      if (obj.employee_id !== undefined) addId(obj.employee_id);
      if (obj.employeeId !== undefined) addId(obj.employeeId);
      return;
    }
    const clean = String(v || '').trim();
    if (clean) recordIds.add(clean);
  };
  const addEmail = (v: unknown) => {
    if (Array.isArray(v)) {
      v.forEach(addEmail);
      return;
    }
    const str = String(v || '').trim().toLowerCase();
    if (!str) return;
    const match = str.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
    if (match) recordEmails.add(match[0]);
  };
  const addName = (v: unknown) => {
    if (Array.isArray(v)) {
      v.forEach(addName);
      return;
    }
    addEmail(v);
    const norm = normalizePbRelayName(v);
    if (norm && norm.length >= 3) recordNames.add(norm);
  };
  const addRole = (v: unknown) => {
    const norm = normalizePbRelayRole(v);
    if (norm) recordRoles.add(norm);
  };

  // Requester fields
  addId(raw?.requested_by_id);
  addId(raw?.requester_id);
  addId(raw?.requesterId);
  addId(raw?.requester_employee_id);
  addId(raw?.requesterEmployeeId);
  addId(raw?.requester);
  addId(raw?.user_id);
  addId(raw?.created_by);
  addId(expand?.requested_by_id?.id);
  addId(expand?.requested_by_id?.employee_id);
  addEmail(raw?.requester_email);
  addEmail(raw?.requesterEmail);
  addEmail(expand?.requested_by_id?.email);
  addName(raw?.requested_by_name);
  addName(raw?.requesterName);
  addName(raw?.requester_name);
  addName(expand?.requested_by_id?.name);
  addName(expand?.requested_by_id?.full_name);

  // Approver / workflow fields
  addId(raw?.approved_by);
  addId(raw?.approver);
  addId(raw?.approver_id);
  addId(raw?.assigned_approver_id);
  addId(raw?.assignedApproverId);
  addId(raw?.assigned_approver_employee_id);
  addId(raw?.assignedApproverEmployeeId);
  addId(raw?.cc_partner_id);
  addId(raw?.ccPartnerId);
  addId(expand?.approved_by?.id);
  addId(expand?.approved_by?.employee_id);
  addEmail(raw?.approver_email);
  addEmail(raw?.assigned_approver_email);
  addEmail(raw?.assignedApproverEmail);
  addEmail(raw?.cc_partner_email);
  addEmail(raw?.ccPartnerEmail);
  addEmail(expand?.approved_by?.email);
  addName(raw?.approver_name);
  addName(raw?.assigned_approver_name);
  addName(raw?.assignedApproverName);
  addName(raw?.cc_partner_name);
  addName(raw?.ccPartnerName);
  addName(expand?.approved_by?.name);
  addName(expand?.approved_by?.full_name);
  addRole(raw?.assigned_approver_role);
  addRole(raw?.assignedApproverRole);
  addRole(raw?.approver_role);

  const inspectList = (list: unknown) => {
    if (!Array.isArray(list)) return;
    list.forEach((entry: any) => {
      if (!entry) return;
      if (typeof entry === 'string') {
        addId(entry);
        addName(entry);
        addRole(entry);
        return;
      }
      if (typeof entry === 'object') {
        addId(entry.id);
        addId(entry.userId);
        addId(entry.user_id);
        addId(entry.employeeId);
        addId(entry.employee_id);
        addId(entry.approverId);
        addId(entry.approver_id);
        addEmail(entry.email);
        addEmail(entry.approverEmail);
        addEmail(entry.approver_email);
        addName(entry.name);
        addName(entry.approverName);
        addName(entry.approver_name);
        addName(entry.actorName);
        addRole(entry.role);
        addRole(entry.roleTitle);
        addRole(entry.approverRole);
      }
    });
  };

  inspectList(raw?.notified_recipients);
  inspectList(raw?.notifiedRecipients);
  inspectList(raw?.steps);
  inspectList(raw?.approval_steps);
  inspectList(raw?.approvalSteps);
  inspectList(raw?.approvers);

  if (notesMeta) {
    addId(notesMeta.requesterId);
    addId(notesMeta.requesterEmployeeId);
    addEmail(notesMeta.requesterEmail);
    addName(notesMeta.requesterName);
    addId(notesMeta.assignedApproverId);
    addId(notesMeta.assignedApproverEmployeeId);
    addEmail(notesMeta.assignedApproverEmail);
    addName(notesMeta.assignedApproverName);
    addRole(notesMeta.assignedApproverRole);
    addId(notesMeta.ccPartnerId);
    addEmail(notesMeta.ccPartnerEmail);
    addName(notesMeta.ccPartnerName);
    inspectList(notesMeta.notifiedRecipients);
    inspectList(notesMeta.steps);
    inspectList(notesMeta.approvalSteps);
    inspectList(notesMeta.approvers);
  }

  for (const id of userIds) {
    if (recordIds.has(id)) return true;
  }
  for (const email of userEmails) {
    if (recordEmails.has(email)) return true;
  }
  for (const name of userNames) {
    if (recordNames.has(name)) return true;
  }

  const hasSpecificApprover =
    Boolean(
      raw?.approved_by ||
        raw?.assigned_approver_id ||
        raw?.assignedApproverId ||
        raw?.assigned_approver_email ||
        raw?.assignedApproverEmail ||
        notesMeta?.assignedApproverId ||
        notesMeta?.assignedApproverEmail
    );
  if (!hasSpecificApprover && recordRoles.size > 0) {
    for (const r of userRoles) {
      if (recordRoles.has(r)) return true;
    }
  }

  return false;
}

const SERVER_GENERIC_APPROVER_NAMES = new Set([
  'managing partner',
  'assigned approver',
  'approver',
  'final approver',
  'firm partner',
  'senior approver',
]);

function pbRelayRecordRequestedByUser(
  raw: Record<string, any>,
  userIds: Set<string>,
  userEmails: Set<string>,
  userNames: Set<string>
): boolean {
  const expand = raw?.expand && typeof raw.expand === 'object' ? raw.expand : {};
  const notesMeta = parsePbRelayNotesMeta(raw?.notes);
  const reqIds = new Set<string>();
  const reqEmails = new Set<string>();
  const reqNames = new Set<string>();

  const addId = (v: unknown) => {
    if (Array.isArray(v)) {
      v.forEach(addId);
      return;
    }
    if (v && typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      if (obj.id !== undefined) addId(obj.id);
      if (obj.employee_id !== undefined) addId(obj.employee_id);
      if (obj.employeeId !== undefined) addId(obj.employeeId);
      return;
    }
    const clean = String(v || '').trim();
    if (clean) reqIds.add(clean);
  };
  const addEmail = (v: unknown) => {
    if (Array.isArray(v)) {
      v.forEach(addEmail);
      return;
    }
    const str = String(v || '').trim().toLowerCase();
    const match = str.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
    if (match) reqEmails.add(match[0]);
  };
  const addName = (v: unknown) => {
    if (Array.isArray(v)) {
      v.forEach(addName);
      return;
    }
    addEmail(v);
    const norm = normalizePbRelayName(v);
    if (norm && norm.length >= 3) reqNames.add(norm);
  };

  addId(raw?.requested_by_id);
  addId(raw?.requester_id);
  addId(raw?.requesterId);
  addId(raw?.requester_employee_id);
  addId(raw?.requesterEmployeeId);
  addId(raw?.requester);
  addId(raw?.user_id);
  addId(raw?.created_by);
  addId(expand?.requested_by_id?.id);
  addId(expand?.requested_by_id?.employee_id);
  addEmail(raw?.requester_email);
  addEmail(raw?.requesterEmail);
  addEmail(expand?.requested_by_id?.email);
  addName(raw?.requested_by_name);
  addName(raw?.requesterName);
  addName(raw?.requester_name);
  addName(expand?.requested_by_id?.name);
  addName(expand?.requested_by_id?.full_name);

  if (notesMeta) {
    addId(notesMeta.requesterId);
    addId(notesMeta.requesterEmployeeId);
    addEmail(notesMeta.requesterEmail);
    addName(notesMeta.requesterName);
  }

  for (const id of userIds) {
    if (reqIds.has(id)) return true;
  }
  for (const email of userEmails) {
    if (reqEmails.has(email)) return true;
  }
  for (const name of userNames) {
    if (reqNames.has(name)) return true;
  }
  return false;
}

function pbRelayRecordAssignedToApprover(
  raw: Record<string, any>,
  userIds: Set<string>,
  userEmails: Set<string>,
  userNames: Set<string>,
  userRoles: Set<string>
): boolean {
  if (pbRelayRecordRequestedByUser(raw, userIds, userEmails, userNames)) {
    return false;
  }

  const expand = raw?.expand && typeof raw.expand === 'object' ? raw.expand : {};
  const notesMeta = parsePbRelayNotesMeta(raw?.notes);
  const assignedIds = new Set<string>();
  const assignedEmails = new Set<string>();
  const assignedNames = new Set<string>();
  const assignedRoles = new Set<string>();

  const addId = (v: unknown) => {
    if (Array.isArray(v)) {
      v.forEach(addId);
      return;
    }
    if (v && typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      if (obj.id !== undefined) addId(obj.id);
      if (obj.employee_id !== undefined) addId(obj.employee_id);
      if (obj.employeeId !== undefined) addId(obj.employeeId);
      return;
    }
    const clean = String(v || '').trim();
    if (clean) assignedIds.add(clean);
  };
  const addEmail = (v: unknown) => {
    if (Array.isArray(v)) {
      v.forEach(addEmail);
      return;
    }
    const str = String(v || '').trim().toLowerCase();
    const match = str.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
    if (match) assignedEmails.add(match[0]);
  };
  const addName = (v: unknown) => {
    if (Array.isArray(v)) {
      v.forEach(addName);
      return;
    }
    addEmail(v);
    const norm = normalizePbRelayName(v);
    if (norm && norm.length >= 3 && !SERVER_GENERIC_APPROVER_NAMES.has(norm)) {
      assignedNames.add(norm);
    }
  };
  const addRole = (v: unknown) => {
    const norm = normalizePbRelayRole(v);
    if (norm) assignedRoles.add(norm);
  };

  addId(raw?.approved_by);
  addId(raw?.approver);
  addId(raw?.approver_id);
  addId(raw?.assigned_approver_id);
  addId(raw?.assignedApproverId);
  addId(raw?.assigned_approver_employee_id);
  addId(raw?.assignedApproverEmployeeId);
  addId(expand?.approved_by?.id);
  addId(expand?.approved_by?.employee_id);
  addEmail(raw?.approver_email);
  addEmail(raw?.assigned_approver_email);
  addEmail(raw?.assignedApproverEmail);
  addEmail(expand?.approved_by?.email);
  addName(raw?.approver_name);
  addName(raw?.assigned_approver_name);
  addName(raw?.assignedApproverName);
  addName(expand?.approved_by?.name);
  addName(expand?.approved_by?.full_name);
  addRole(raw?.assigned_approver_role);
  addRole(raw?.assignedApproverRole);
  addRole(raw?.approver_role);

  const inspectSteps = (list: unknown) => {
    if (!Array.isArray(list)) return;
    list.forEach((entry: any) => {
      if (!entry || typeof entry !== 'object') return;
      addId(entry.approverId);
      addId(entry.approver_id);
      addId(entry.userId);
      addId(entry.employeeId);
      addEmail(entry.approverEmail);
      addEmail(entry.approver_email);
      addEmail(entry.email);
      addName(entry.approverName);
      addName(entry.approver_name);
      addRole(entry.approverRole);
      addRole(entry.approver_role);
    });
  };
  inspectSteps(raw?.steps);
  inspectSteps(raw?.approval_steps);
  inspectSteps(raw?.approvalSteps);

  if (notesMeta) {
    addId(notesMeta.assignedApproverId);
    addId(notesMeta.assignedApproverEmployeeId);
    addEmail(notesMeta.assignedApproverEmail);
    addName(notesMeta.assignedApproverName);
    addRole(notesMeta.assignedApproverRole);
    inspectSteps(notesMeta.steps);
    inspectSteps(notesMeta.approvalSteps);
  }

  for (const id of userIds) {
    if (assignedIds.has(id)) return true;
  }
  for (const email of userEmails) {
    if (assignedEmails.has(email)) return true;
  }
  for (const name of userNames) {
    if (assignedNames.has(name)) return true;
  }

  const hasSpecificPerson =
    assignedIds.size > 0 || assignedEmails.size > 0 || assignedNames.size > 0;
  if (!hasSpecificPerson && assignedRoles.size > 0) {
    for (const r of userRoles) {
      if (assignedRoles.has(r)) return true;
    }
  }
  return false;
}

app.get('/api/requisitions/pb', async (req: Request, res: Response) => {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const [verifiedUser, pbSuperuserToken] = await Promise.all([
      pbVerifyUserTokenForRequisitionRelay(token),
      getPbSuperuserToken(),
    ]);
    if (!verifiedUser?.id) {
      return res.status(401).json({ success: false, error: 'Invalid or expired session token.' });
    }

    const db = readDatabase();
    const dbUsers = Array.isArray((db as any).users) ? (db as any).users : [];
    const verifiedEmailLower = String(verifiedUser.email || '').trim().toLowerCase();
    const matchedDbUser = dbUsers.find(
      (u: any) =>
        String(u?.id || '').trim() === String(verifiedUser.id).trim() ||
        (verifiedEmailLower && String(u?.email || '').trim().toLowerCase() === verifiedEmailLower)
    );

    const pbAuthToken = pbSuperuserToken || token;
    let broadVisibility = hasBroadRequisitionRelayVisibility(verifiedUser, matchedDbUser, db);
    const employeePromise = resolvePbEmployeeForRequisitionRelay(verifiedUser, pbAuthToken);

    const byId = new Map<string, any>();
    const mergePbItems = (items: any[]) => {
      items.forEach((item: any) => {
        const id = String(item?.id || '').trim();
        if (id && (!byId.has(id) || shouldReplacePbRelayRecord(byId.get(id), item))) {
          byId.set(id, item);
        }
      });
    };

    const queryAttempts = [
      'sort=-created&expand=requested_by_id,approved_by',
      'sort=-created',
      '',
    ];
    const orderedAttemptIndices = [
      pbReqRelayWorkingQueryIdx,
      ...queryAttempts.map((_, idx) => idx).filter((idx) => idx !== pbReqRelayWorkingQueryIdx),
    ];

    const fetchUnfilteredPb = async () => {
      for (const idx of orderedAttemptIndices) {
        const qs = queryAttempts[idx];
        let attemptOk = false;
        for (let page = 1; page <= 10; page += 1) {
          const query = qs ? `page=${page}&perPage=200&${qs}` : `page=${page}&perPage=200`;
          const pbRes = await pbRequest<any>(`/api/collections/requisitions/records?${query}`, {
            method: 'GET',
            token: pbAuthToken,
          });
          if (!pbRes.ok || !Array.isArray(pbRes.data?.items)) {
            break;
          }
          attemptOk = true;
          const items = pbRes.data.items;
          if (items.length > 0) {
            mergePbItems(items);
          }
          const totalPages = Number(pbRes.data?.totalPages || 1);
          if (page >= totalPages || items.length < 200) {
            break;
          }
        }
        if (attemptOk) {
          pbReqRelayWorkingQueryIdx = idx;
          break;
        }
      }
    };

    const fetchScopedPbForIds = async (candidateIds: string[]) => {
      if (candidateIds.length === 0) return;
      const combinedFilter = candidateIds
        .flatMap((id) => {
          const safe = escapePbFilter(id);
          return [
            `approved_by="${safe}"`,
            `approved_by~"${safe}"`,
            `requested_by_id="${safe}"`,
          ];
        })
        .join(' || ');
      const encodedCombined = encodeURIComponent(combinedFilter);
      const expandedRes = await pbRequest<any>(
        `/api/collections/requisitions/records?page=1&perPage=200&filter=${encodedCombined}&expand=requested_by_id,approved_by`,
        { method: 'GET', token: pbAuthToken }
      );
      if (expandedRes.ok && Array.isArray(expandedRes.data?.items)) {
        mergePbItems(expandedRes.data.items);
        return;
      }
      const plainRes = await pbRequest<any>(
        `/api/collections/requisitions/records?page=1&perPage=200&filter=${encodedCombined}`,
        { method: 'GET', token: pbAuthToken }
      );
      if (plainRes.ok && Array.isArray(plainRes.data?.items)) {
        mergePbItems(plainRes.data.items);
        return;
      }
      // Fallback only if combined filter syntax was rejected: run individual filters in parallel
      const approvedExact = candidateIds.map((id) => `approved_by="${escapePbFilter(id)}"`).join(' || ');
      const approvedLike = candidateIds.map((id) => `approved_by~"${escapePbFilter(id)}"`).join(' || ');
      const requesterExact = candidateIds.map((id) => `requested_by_id="${escapePbFilter(id)}"`).join(' || ');
      const results = await Promise.all(
        [approvedExact, approvedLike, requesterExact].map((filterExpr) =>
          pbRequest<any>(
            `/api/collections/requisitions/records?page=1&perPage=200&filter=${encodeURIComponent(filterExpr)}`,
            { method: 'GET', token: pbAuthToken }
          )
        )
      );
      results.forEach((pbRes) => {
        if (pbRes.ok && Array.isArray(pbRes.data?.items)) {
          mergePbItems(pbRes.data.items);
        }
      });
    };

    const initialScopedCandidateIds = !pbSuperuserToken
      ? Array.from(
          new Set(
            [
              verifiedUser?.id,
              verifiedUser?.employee_id,
              verifiedUser?.employeeId,
              matchedDbUser?.id,
              matchedDbUser?.employeeId,
              matchedDbUser?.employee_id,
            ]
              .map((v) => String(v || '').trim())
              .filter(Boolean)
          )
        )
      : [];

    const [matchedPbEmployee] = await Promise.all([
      employeePromise,
      fetchUnfilteredPb(),
      !pbSuperuserToken && initialScopedCandidateIds.length > 0
        ? fetchScopedPbForIds(initialScopedCandidateIds)
        : Promise.resolve(),
    ]);

    if (!broadVisibility && matchedPbEmployee) {
      broadVisibility = hasBroadRequisitionRelayVisibility(
        verifiedUser,
        matchedDbUser,
        db,
        matchedPbEmployee
      );
    }

    // If employee record introduced additional IDs not yet queried when superuser token is absent
    if (!pbSuperuserToken && matchedPbEmployee) {
      const initialSet = new Set(initialScopedCandidateIds);
      const extraIds = [matchedPbEmployee?.id, matchedPbEmployee?.employee_id]
        .map((v) => String(v || '').trim())
        .filter((v) => Boolean(v) && !initialSet.has(v));
      if (extraIds.length > 0) {
        await fetchScopedPbForIds(extraIds);
      }
    }

    // Merge server-mirrored requisitions (preferring terminal decision status or newer updates)
    const dbReqs = Array.isArray((db as any).requisitions) ? (db as any).requisitions : [];
    const verifiedReqRole = resolveCanonicalRole(
      verifiedUser?.role_id || verifiedUser?.role,
      verifiedUser?.role_title,
      verifiedUser?.is_super_admin,
      verifiedUser?.email
    );
    const livePbReqsCount = byId.size;
    dbReqs.forEach((item: any) => {
      const id = String(item?.id || '').trim();
      if (!id) return;
      const existing = byId.get(id);
      if (!existing || shouldReplacePbRelayRecord(existing, item)) {
        byId.set(id, item);
      }
    });

    if (broadVisibility && livePbReqsCount > 0 && (pbSuperuserToken || verifiedReqRole.isSuperAdmin)) {
      const nextMirroredReqs = Array.from(byId.values());
      if (nextMirroredReqs.length !== dbReqs.length) {
        (db as any).requisitions = nextMirroredReqs;
        writeDatabase(db);
      }
    }

    res.setHeader('Cache-Control', 'no-store');
    const allItems = Array.from(byId.values());

    const userIds = new Set<string>(
      [
        verifiedUser?.id,
        verifiedUser?.employee_id,
        verifiedUser?.employeeId,
        matchedDbUser?.id,
        matchedDbUser?.employeeId,
        matchedDbUser?.employee_id,
        matchedPbEmployee?.id,
        matchedPbEmployee?.employee_id,
      ]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    );
    const userEmails = new Set<string>(
      [verifiedUser?.email, matchedDbUser?.email, matchedPbEmployee?.email]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const userNames = new Set<string>(
      [
        verifiedUser?.name,
        verifiedUser?.full_name,
        matchedDbUser?.name,
        matchedDbUser?.fullName,
        matchedPbEmployee?.full_name,
        matchedPbEmployee?.name,
      ]
        .map((v) => normalizePbRelayName(v))
        .filter((v) => v.length >= 3)
    );
    const userRoles = new Set<string>(
      [
        verifiedUser?.role,
        verifiedUser?.role_id,
        verifiedUser?.role_title,
        verifiedUser?.roleTitle,
        verifiedUser?.title,
        verifiedUser?.position,
        verifiedUser?.job_title,
        verifiedUser?.jobTitle,
        matchedDbUser?.role,
        matchedDbUser?.roleId,
        matchedDbUser?.roleTitle,
        matchedDbUser?.role_title,
        matchedDbUser?.title,
        matchedDbUser?.jobTitle,
        matchedDbUser?.job_title,
        matchedPbEmployee?.role,
        matchedPbEmployee?.role_id,
        matchedPbEmployee?.role_title,
        matchedPbEmployee?.title,
        matchedPbEmployee?.job_title,
      ]
        .map((v) => normalizePbRelayRole(v))
        .filter(Boolean)
    );

    const isAnyApprover = Boolean(
      broadVisibility ||
        verifiedUser?.can_approve_leave ||
        verifiedUser?.is_final_approver ||
        verifiedUser?.is_level1_approver ||
        verifiedUser?.is_level2_approver ||
        verifiedUser?.is_branch_admin ||
        matchedDbUser?.canApproveLeave ||
        matchedDbUser?.can_approve_leave ||
        matchedDbUser?.isFinalApprover ||
        matchedDbUser?.isLevel1Approver ||
        matchedDbUser?.isLevel2Approver ||
        matchedDbUser?.isBranchAdmin ||
        matchedPbEmployee?.can_approve_leave ||
        matchedPbEmployee?.is_final_approver ||
        matchedPbEmployee?.is_level1_approver ||
        matchedPbEmployee?.is_level2_approver ||
        matchedPbEmployee?.is_branch_admin ||
        allItems.some((item) =>
          pbRelayRecordAssignedToApprover(item, userIds, userEmails, userNames, userRoles)
        )
    );

    const scopedItems = allItems.filter((item) => {
      const notesMeta = parsePbRelayNotesMeta(item?.notes);
      const itemStatus = normalizeServerRequisitionStatus(
        item?.status || item?.stage || notesMeta?.status || notesMeta?.stage
      );
      if (itemStatus === 'Pending Approval') {
        return (
          pbRelayRecordRequestedByUser(item, userIds, userEmails, userNames) ||
          pbRelayRecordAssignedToApprover(item, userIds, userEmails, userNames, userRoles)
        );
      }
      if (itemStatus === 'Approved') {
        if (isAnyApprover) return true;
        return pbRelayRecordVisibleToUser(item, userIds, userEmails, userNames, userRoles);
      }
      if (broadVisibility) return true;
      return pbRelayRecordVisibleToUser(item, userIds, userEmails, userNames, userRoles);
    });

    return res.json({ success: true, items: scopedItems });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: String(err?.message || 'Failed to load requisitions.').replace(/\bPocketBase\b/gi, 'server'),
    });
  }
});

app.post('/api/requisitions/pb/sync', async (req: Request, res: Response) => {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const verifiedUser = await pbVerifyUserTokenForRequisitionRelay(token);
    if (!verifiedUser?.id) {
      return res.status(401).json({ success: false, error: 'Invalid or expired session token.' });
    }

    const rawItems = Array.isArray(req.body?.items)
      ? req.body.items
      : req.body?.item && typeof req.body.item === 'object'
      ? [req.body.item]
      : [];
    if (rawItems.length === 0) {
      return res.json({ success: true, synced: 0 });
    }

    const db = readDatabase();
    const dbUsers = Array.isArray((db as any).users) ? (db as any).users : [];
    const verifiedEmailLower = String(verifiedUser.email || '').trim().toLowerCase();
    const matchedDbUser = dbUsers.find(
      (u: any) =>
        String(u?.id || '').trim() === String(verifiedUser.id).trim() ||
        (verifiedEmailLower && String(u?.email || '').trim().toLowerCase() === verifiedEmailLower)
    );
    let matchedPbEmployee: any = null;
    let broadVisibility = hasBroadRequisitionRelayVisibility(verifiedUser, matchedDbUser, db);
    if (!broadVisibility) {
      const pbSyncToken = (await getPbSuperuserToken()) || token;
      matchedPbEmployee = await resolvePbEmployeeForRequisitionRelay(verifiedUser, pbSyncToken);
      if (matchedPbEmployee) {
        broadVisibility = hasBroadRequisitionRelayVisibility(
          verifiedUser,
          matchedDbUser,
          db,
          matchedPbEmployee
        );
      }
    }

    const userIds = new Set<string>(
      [
        verifiedUser?.id,
        verifiedUser?.employee_id,
        verifiedUser?.employeeId,
        matchedDbUser?.id,
        matchedDbUser?.employeeId,
        matchedDbUser?.employee_id,
        matchedPbEmployee?.id,
        matchedPbEmployee?.employee_id,
      ]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    );
    const userEmails = new Set<string>(
      [verifiedUser?.email, matchedDbUser?.email]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const userNames = new Set<string>(
      [
        verifiedUser?.name,
        verifiedUser?.full_name,
        matchedDbUser?.name,
        matchedDbUser?.fullName,
      ]
        .map((v) => normalizePbRelayName(v))
        .filter((v) => v.length >= 3)
    );
    const userRoles = new Set<string>(
      [
        verifiedUser?.role,
        verifiedUser?.role_id,
        verifiedUser?.role_title,
        verifiedUser?.roleTitle,
        verifiedUser?.title,
        verifiedUser?.position,
        verifiedUser?.job_title,
        verifiedUser?.jobTitle,
        matchedDbUser?.role,
        matchedDbUser?.roleId,
        matchedDbUser?.roleTitle,
        matchedDbUser?.role_title,
        matchedDbUser?.title,
        matchedDbUser?.jobTitle,
        matchedDbUser?.job_title,
      ]
        .map((v) => normalizePbRelayRole(v))
        .filter(Boolean)
    );

    const existingList: any[] = Array.isArray((db as any).requisitions)
      ? [...(db as any).requisitions]
      : [];
    const byId = new Map<string, any>();
    existingList.forEach((entry) => {
      const id = String(entry?.id || '').trim();
      if (id) byId.set(id, entry);
    });

    let syncedCount = 0;
    for (const incoming of rawItems.slice(0, 200)) {
      if (!incoming || typeof incoming !== 'object') continue;
      const id = String(incoming.id || '').trim();
      if (!id || !/^[a-zA-Z0-9_-]{4,64}$/.test(id)) continue;

      if (
        !broadVisibility &&
        !pbRelayRecordVisibleToUser(incoming, userIds, userEmails, userNames, userRoles)
      ) {
        continue;
      }

      const existing = byId.get(id);
      if (!existing || shouldReplacePbRelayRecord(existing, incoming)) {
        byId.set(id, {
          ...(existing || {}),
          ...incoming,
          id,
          updated: incoming.updated || incoming.updatedAt || new Date().toISOString(),
        });
        syncedCount += 1;
      }
    }

    if (syncedCount > 0) {
      (db as any).requisitions = Array.from(byId.values());
      writeDatabase(db);
    }

    return res.json({ success: true, synced: syncedCount });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to sync requisitions.',
    });
  }
});

app.post('/api/requisitions/pb/:id/decision', async (req: Request, res: Response) => {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const verifiedUser = await pbVerifyUserToken(token);
    if (!verifiedUser?.id) {
      return res.status(401).json({ success: false, error: 'Invalid or expired session token.' });
    }

    const reqId = String(req.params.id || '').trim();
    if (!reqId || !/^[a-zA-Z0-9_-]{4,64}$/.test(reqId)) {
      return res.status(400).json({ success: false, error: 'Invalid requisition ID.' });
    }

    const actionRaw = String(req.body?.action || '').trim();
    const action: 'Approved' | 'Declined' | 'Canceled' | null =
      actionRaw === 'Approved'
        ? 'Approved'
        : actionRaw === 'Declined'
        ? 'Declined'
        : actionRaw === 'Canceled'
        ? 'Canceled'
        : null;
    if (!action) {
      return res.status(400).json({ success: false, error: 'Valid decision action is required.' });
    }
    const reason = String(req.body?.reason || '').trim().slice(0, 1500);
    if (action === 'Declined' && !reason) {
      return res.status(400).json({ success: false, error: 'Decline reason is required.' });
    }

    const db = readDatabase();
    const dbUsers = Array.isArray((db as any).users) ? (db as any).users : [];
    const verifiedEmailLower = String(verifiedUser.email || '').trim().toLowerCase();
    const matchedDbUser = dbUsers.find(
      (u: any) =>
        String(u?.id || '').trim() === String(verifiedUser.id).trim() ||
        (verifiedEmailLower && String(u?.email || '').trim().toLowerCase() === verifiedEmailLower)
    );
    const existingList: any[] = Array.isArray((db as any).requisitions)
      ? [...(db as any).requisitions]
      : [];
    const idx = existingList.findIndex((r: any) => String(r?.id || '').trim() === reqId);
    const pbAuthToken = (await getPbSuperuserToken()) || token;
    const matchedPbEmployee = await resolvePbEmployeeForRequisitionRelay(verifiedUser, pbAuthToken);
    let broadVisibility = hasBroadRequisitionRelayVisibility(
      verifiedUser,
      matchedDbUser,
      db,
      matchedPbEmployee
    );

    let currentRecord: any = idx >= 0 ? existingList[idx] : null;
    if (!currentRecord) {
      const pbOne = await pbRequest<any>(`/api/collections/requisitions/records/${encodeURIComponent(reqId)}`, {
        method: 'GET',
        token: pbAuthToken,
      });
      if (pbOne.ok && pbOne.data?.id) {
        currentRecord = pbOne.data;
      }
    }
    if (!currentRecord) {
      return res.status(404).json({ success: false, error: 'Requisition not found.' });
    }

    const currentStatus = normalizeServerRequisitionStatus(
      currentRecord?.status || currentRecord?.stage || parsePbRelayNotesMeta(currentRecord?.notes)?.stage
    );
    if (currentStatus !== 'Pending Approval') {
      return res.status(409).json({
        success: false,
        error: `Only Pending Approval requisitions can be ${action === 'Canceled' ? 'withdrawn' : action.toLowerCase()} (current status: ${currentStatus}).`,
      });
    }

    const userIds = new Set<string>(
      [
        verifiedUser?.id,
        verifiedUser?.employee_id,
        verifiedUser?.employeeId,
        matchedDbUser?.id,
        matchedDbUser?.employeeId,
        matchedDbUser?.employee_id,
        matchedPbEmployee?.id,
        matchedPbEmployee?.employee_id,
      ]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    );
    const userEmails = new Set<string>(
      [verifiedUser?.email, matchedDbUser?.email]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const userNames = new Set<string>(
      [
        verifiedUser?.name,
        verifiedUser?.full_name,
        matchedDbUser?.name,
        matchedDbUser?.fullName,
      ]
        .map((v) => normalizePbRelayName(v))
        .filter((v) => v.length >= 3)
    );
    const userRoles = new Set<string>(
      [
        verifiedUser?.role,
        verifiedUser?.role_id,
        verifiedUser?.role_title,
        verifiedUser?.roleTitle,
        verifiedUser?.title,
        verifiedUser?.position,
        verifiedUser?.job_title,
        verifiedUser?.jobTitle,
        matchedDbUser?.role,
        matchedDbUser?.roleId,
        matchedDbUser?.roleTitle,
        matchedDbUser?.role_title,
        matchedDbUser?.title,
        matchedDbUser?.jobTitle,
        matchedDbUser?.job_title,
      ]
        .map((v) => normalizePbRelayRole(v))
        .filter(Boolean)
    );

    const notesMeta = parsePbRelayNotesMeta(currentRecord?.notes) || {};
    const reqOwnerIds = [
      currentRecord?.requested_by_id,
      currentRecord?.requester_id,
      currentRecord?.requesterId,
      currentRecord?.requester,
      notesMeta?.requesterId,
    ]
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    const reqOwnerEmails = [
      currentRecord?.requester_email,
      currentRecord?.requesterEmail,
      notesMeta?.requesterEmail,
    ]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean);
    const isRequester =
      reqOwnerIds.some((id) => userIds.has(id)) || reqOwnerEmails.some((em) => userEmails.has(em));

    const verifiedReqRole = resolveCanonicalRole(
      verifiedUser?.role_id || verifiedUser?.role || matchedDbUser?.roleId || matchedDbUser?.role,
      verifiedUser?.role_title || matchedDbUser?.roleTitle,
      verifiedUser?.is_super_admin ?? matchedDbUser?.isSuperAdmin,
      verifiedUser?.email
    );
    const isSuperAdminActor = Boolean(verifiedReqRole.isSuperAdmin);

    if (action === 'Canceled') {
      if (!isSuperAdminActor && !isRequester && !broadVisibility) {
        return res.status(403).json({
          success: false,
          error: 'Only the requester or an authorized administrator can withdraw this requisition.',
        });
      }
    } else {
      if (isRequester && !isSuperAdminActor) {
        return res.status(403).json({
          success: false,
          error: 'Requesters cannot approve or decline their own requisition.',
        });
      }
      const isParticipant = pbRelayRecordVisibleToUser(
        currentRecord,
        userIds,
        userEmails,
        userNames,
        userRoles
      );
      if (!isSuperAdminActor && !broadVisibility && !isParticipant) {
        return res.status(403).json({
          success: false,
          error: 'You are not assigned to approve this requisition.',
        });
      }
    }

    const nowIso = new Date().toISOString();
    const actorName = String(
      req.body?.actorName || verifiedUser?.name || verifiedUser?.full_name || verifiedUser?.email || 'Approver'
    ).trim();
    const actorRole = String(
      req.body?.actorRole || verifiedUser?.role_title || verifiedUser?.role || 'Approver'
    ).trim();
    const incomingNotes = typeof req.body?.notes === 'string' && req.body.notes.trim() ? req.body.notes.trim() : null;
    const mergedNotesObj = {
      ...notesMeta,
      stage: action,
      status: action,
      approverNote: reason || notesMeta?.approverNote,
      ...(action === 'Declined' ? { declineReason: reason } : {}),
      ...(action === 'Canceled' ? { cancelReason: reason || 'Withdrawn by requester.' } : {}),
    };
    const nextNotes = incomingNotes || JSON.stringify(mergedNotesObj);

    // Best-effort sync back to PocketBase (retries select-option variants on HTTP 400)
    const statusCandidates =
      action === 'Approved'
        ? ['Approved', 'approved']
        : action === 'Declined'
        ? ['Declined', 'declined', 'Rejected', 'rejected', 'Denied', 'denied']
        : ['Canceled', 'Cancelled', 'canceled', 'cancelled', 'Withdrawn', 'withdrawn'];
    let pbUpdateRes: { ok: boolean; status: number; data: any; error?: string } = {
      ok: false,
      status: 0,
      data: null,
    };
    for (const statusValue of statusCandidates) {
      const pbPatchPayload: Record<string, any> = {
        status: statusValue,
        notes: nextNotes,
        ...(action !== 'Canceled' ? { approved_by: verifiedUser.id } : {}),
      };
      pbUpdateRes = await pbRequest<any>(
        `/api/collections/requisitions/records/${encodeURIComponent(reqId)}`,
        {
          method: 'PATCH',
          token: pbAuthToken,
          body: pbPatchPayload,
        }
      );
      if (pbUpdateRes.ok || pbUpdateRes.status !== 400) {
        break;
      }
    }

    const updatedRecord = {
      ...currentRecord,
      ...(pbUpdateRes.ok && pbUpdateRes.data ? pbUpdateRes.data : {}),
      id: reqId,
      status: action,
      stage: action,
      notes: nextNotes,
      approver_comment: reason || currentRecord.approver_comment,
      approverNote: reason || currentRecord.approverNote,
      ...(action === 'Declined' ? { decline_reason: reason, declineReason: reason } : {}),
      ...(action === 'Canceled'
        ? { cancel_reason: reason || 'Withdrawn by requester.', cancelReason: reason || 'Withdrawn by requester.' }
        : {}),
      ...(action !== 'Canceled'
        ? {
            approved_by: verifiedUser.id,
            approver_name: actorName,
            approver_role: actorRole,
            assignedApproverName: actorName,
            assignedApproverRole: actorRole,
          }
        : {}),
      ...(Array.isArray(req.body?.logs) ? { logs: req.body.logs } : {}),
      updated: nowIso,
      updatedAt: nowIso,
    };

    if (idx >= 0) {
      existingList[idx] = updatedRecord;
    } else {
      existingList.unshift(updatedRecord);
    }
    (db as any).requisitions = existingList;
    writeDatabase(db);

    return res.json({ success: true, item: updatedRecord });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to persist requisition decision.',
    });
  }
});

app.get('/api/requisitions', (_req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const list = Array.isArray((db as any).requisitions) ? (db as any).requisitions : [];
    const normalized = list.map((item: any) => {
      const check = validateAndSanitizeBudgetRows(item?.budgetDetails);
      const totalAmount = check.ok ? check.totalAmount : Number(item?.totalAmount ?? item?.amount ?? 0) || 0;
      const status = normalizeServerRequisitionStatus(item?.status || item?.stage);
      return {
        ...item,
        budgetDetails: check.ok ? check.rows : item?.budgetDetails || [],
        totalAmount,
        amount: totalAmount,
        currency: 'UGX',
        status,
        stage: status,
      };
    });
    return res.json({ success: true, requisitions: normalized });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to load requisitions.' });
  }
});

app.post('/api/requisitions', (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const activityName = String(body.activityName || body.purpose || '').trim().slice(0, 240);
    const activityInfo = String(body.activityInfo || '').trim().slice(0, 2000);
    const feeNoteStatus = String(body.feeNoteStatus || '').trim();
    const dateRequired = String(body.dateRequired || '').trim();

    if (!activityName) {
      return res.status(400).json({ success: false, error: 'Activity name is required.' });
    }
    if (!ALLOWED_FEE_NOTE_STATUSES.has(feeNoteStatus)) {
      return res.status(400).json({ success: false, error: 'Valid Fee note Status is required.' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRequired)) {
      return res.status(400).json({ success: false, error: 'Date required must be a valid YYYY-MM-DD date.' });
    }

    const rowCheck = validateAndSanitizeBudgetRows(body.budgetDetails);
    if (!rowCheck.ok) {
      return res.status(400).json({ success: false, error: rowCheck.error });
    }

    const db = readDatabase();
    const actor = resolveRequestActor(req, db);
    const existing: any[] = Array.isArray((db as any).requisitions) ? (db as any).requisitions : [];

    const now = new Date();
    const createdAt = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
      now.getMinutes()
    ).padStart(2, '0')}`;

    const reqNo =
      String(body.requisitionNo || body.requisition_no || body.referenceCode || '').trim() ||
      generateServerReqReferenceCode(existing);

    const created = {
      id: `req-${Date.now()}-${randomUUID().slice(0, 6)}`,
      referenceCode: reqNo,
      requisitionNo: reqNo,
      requesterId: String(body.requesterId || actor.id || '').trim() || undefined,
      requesterEmail: String(body.requesterEmail || actor.email || '').trim().toLowerCase() || undefined,
      requesterName: String(body.requesterName || 'Firm Staff').trim().slice(0, 140),
      requesterRole: String(body.requesterRole || 'Firm Staff').trim().slice(0, 140),
      branch: String(body.branch || actor.branchName || 'Kampala Central (Head Office)').trim().slice(0, 140),
      caseRef: String(body.caseRef || '').trim().slice(0, 120) || undefined,
      activityName,
      activityInfo,
      feeNoteStatus,
      budgetDetails: rowCheck.rows,
      dateRequired,
      // Authoritatively recomputed server-side from validated Budget details rows
      totalAmount: rowCheck.totalAmount,
      purpose: String(body.purpose || activityName).trim().slice(0, 240),
      amount: rowCheck.totalAmount,
      currency: 'UGX',
      status: 'Pending Approval',
      stage: 'Pending Approval',
      currentLevel: 1,
      assignedApproverName: 'Managing Partner / Finance Approver',
      createdAt,
      updatedAt: now.toISOString(),
      logs: [],
    };

    const nextDb = {
      ...db,
      requisitions: [created, ...existing],
    };
    writeDatabase(nextDb);

    return res.status(201).json({ success: true, requisition: created });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to submit requisition.' });
  }
});

app.put('/api/requisitions/:id', (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ success: false, error: 'Requisition ID is required.' });
    }
    const body = req.body || {};
    const db = readDatabase();
    const actor = resolveRequestActor(req, db);
    const existing: any[] = Array.isArray((db as any).requisitions) ? (db as any).requisitions : [];
    const idx = existing.findIndex((r) => String(r?.id) === id);

    if (idx >= 0) {
      const current = existing[idx];
      const existingStatus = normalizeServerRequisitionStatus(current.status || current.stage);
      if (existingStatus === 'Approved') {
        return res.status(403).json({
          success: false,
          error: 'Approved requisitions cannot be edited, withdrawn, or deleted.',
        });
      }
      if (existingStatus !== 'Pending Approval') {
        return res.status(403).json({
          success: false,
          error: `Only pending requisitions can be edited (current status: ${existingStatus}).`,
        });
      }
      if (actor.hasActor && !isApproverActor(actor)) {
        const sameEmail =
          actor.email &&
          current.requesterEmail &&
          String(current.requesterEmail).toLowerCase() === actor.email.toLowerCase();
        const sameId = actor.id && current.requesterId && String(current.requesterId) === actor.id;
        if (!sameEmail && !sameId) {
          return res.status(403).json({
            success: false,
            error: 'Only the requester or an approver can update this requisition.',
          });
        }
      }
    }

    const rowCheck = validateAndSanitizeBudgetRows(body.budgetDetails);
    if (!rowCheck.ok) {
      return res.status(400).json({ success: false, error: rowCheck.error });
    }

    const activityName = String(body.activityName || body.purpose || '').trim().slice(0, 240);
    const feeNoteStatus = String(body.feeNoteStatus || '').trim();
    const dateRequired = String(body.dateRequired || '').trim();

    if (!activityName) {
      return res.status(400).json({ success: false, error: 'Activity name is required.' });
    }
    if (!ALLOWED_FEE_NOTE_STATUSES.has(feeNoteStatus)) {
      return res.status(400).json({ success: false, error: 'Valid Fee note Status is required.' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRequired)) {
      return res.status(400).json({ success: false, error: 'Date required must be a valid YYYY-MM-DD date.' });
    }

    const baseRecord = idx >= 0 ? existing[idx] : {};
    const status = normalizeServerRequisitionStatus(
      idx >= 0 ? baseRecord.status || baseRecord.stage : body.status || body.stage
    );
    const nowIso = new Date().toISOString();

    const updated = {
      id,
      referenceCode: String(baseRecord.referenceCode || body.referenceCode || generateServerReqReferenceCode(existing)).slice(0, 40),
      requesterId: String(baseRecord.requesterId || body.requesterId || actor.id || '').trim() || undefined,
      requesterEmail: String(baseRecord.requesterEmail || body.requesterEmail || actor.email || '').trim().toLowerCase() || undefined,
      requesterName: String(baseRecord.requesterName || body.requesterName || 'Firm Staff').trim().slice(0, 140),
      requesterRole: String(baseRecord.requesterRole || body.requesterRole || 'Firm Staff').trim().slice(0, 140),
      branch: String(baseRecord.branch || body.branch || actor.branchName || 'Kampala Central (Head Office)').trim().slice(0, 140),
      caseRef: String(body.caseRef ?? baseRecord.caseRef ?? '').trim().slice(0, 120) || undefined,
      activityName,
      activityInfo: String(body.activityInfo ?? baseRecord.activityInfo ?? '').trim().slice(0, 2000),
      feeNoteStatus,
      dateRequired,
      budgetDetails: rowCheck.rows,
      totalAmount: rowCheck.totalAmount,
      amount: rowCheck.totalAmount,
      purpose: activityName,
      currency: 'UGX',
      status,
      stage: status,
      currentLevel: status === 'Approved' ? 3 : 1,
      assignedApproverName: String(baseRecord.assignedApproverName || 'Managing Partner / Finance Approver'),
      approverNote: baseRecord.approverNote,
      declineReason: baseRecord.declineReason,
      cancelReason: baseRecord.cancelReason,
      createdAt: String(baseRecord.createdAt || body.createdAt || nowIso.slice(0, 16).replace('T', ' ')),
      updatedAt: nowIso,
      logs: Array.isArray(baseRecord.logs) ? baseRecord.logs : [],
    };

    const nextList = idx >= 0
      ? existing.map((item, i) => (i === idx ? updated : item))
      : [updated, ...existing];

    writeDatabase({ ...db, requisitions: nextList });
    return res.json({ success: true, requisition: updated });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to update requisition.' });
  }
});

app.post('/api/requisitions/:id/decision', (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    const body = req.body || {};
    const actionRaw = String(body.action || '').trim();
    const action: 'Approved' | 'Declined' | null =
      actionRaw === 'Approved'
        ? 'Approved'
        : actionRaw === 'Declined' || actionRaw === 'Denied'
        ? 'Declined'
        : null;

    if (!action) {
      return res.status(400).json({ success: false, error: 'Decision action must be Approved or Declined.' });
    }

    const reason = String(body.reason || '').trim().slice(0, 1000);
    if (action === 'Declined' && !reason) {
      return res.status(400).json({ success: false, error: 'Decline reason is required.' });
    }

    const db = readDatabase();
    const actor = resolveRequestActor(req, db);
    if (!isApproverActor(actor)) {
      return res.status(403).json({ success: false, error: 'Approver permissions required.' });
    }

    const existing: any[] = Array.isArray((db as any).requisitions) ? (db as any).requisitions : [];
    const idx = existing.findIndex((r) => String(r?.id) === id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Requisition not found.' });
    }

    const current = existing[idx];
    const currentStatus = normalizeServerRequisitionStatus(current.status || current.stage);
    if (currentStatus !== 'Pending Approval') {
      return res.status(400).json({
        success: false,
        error: `Cannot ${action.toLowerCase()} a requisition that is already ${currentStatus}.`,
      });
    }

    const now = new Date();
    const timestamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
      now.getMinutes()
    ).padStart(2, '0')}`;

    const logEntry = {
      id: `log-${Date.now()}-${randomUUID().slice(0, 6)}`,
      level: 1,
      action,
      actorName: String(body.actorName || actor.email || 'Approver').trim().slice(0, 140),
      actorRole: String(body.actorRole || actor.role || 'Approver').trim().slice(0, 140),
      reason: reason || (action === 'Approved' ? 'Approved for activity disbursement.' : ''),
      timestamp,
    };

    const rowCheck = validateAndSanitizeBudgetRows(current.budgetDetails);
    const totalAmount = rowCheck.ok ? rowCheck.totalAmount : Number(current.totalAmount ?? current.amount ?? 0);

    const updated = {
      ...current,
      totalAmount,
      amount: totalAmount,
      status: action,
      stage: action,
      currentLevel: action === 'Approved' ? 3 : 1,
      approverNote: reason || current.approverNote,
      declineReason: action === 'Declined' ? reason : current.declineReason,
      updatedAt: now.toISOString(),
      logs: [...(Array.isArray(current.logs) ? current.logs : []), logEntry],
    };

    const nextList = existing.map((item, i) => (i === idx ? updated : item));
    writeDatabase({ ...db, requisitions: nextList });

    return res.json({ success: true, requisition: updated });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to record decision.' });
  }
});

app.post('/api/requisitions/:id/cancel', (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    const body = req.body || {};
    const reason = String(body.reason || '').trim().slice(0, 1000);

    const db = readDatabase();
    const actor = resolveRequestActor(req, db);
    const existing: any[] = Array.isArray((db as any).requisitions) ? (db as any).requisitions : [];
    const idx = existing.findIndex((r) => String(r?.id) === id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Requisition not found.' });
    }

    const current = existing[idx];
    const currentStatus = normalizeServerRequisitionStatus(current.status || current.stage);
    if (currentStatus === 'Approved') {
      return res.status(403).json({
        success: false,
        error:
          'Approved requisitions cannot be withdrawn, edited, or deleted. Only pending requests can be withdrawn.',
      });
    }
    if (currentStatus === 'Canceled') {
      return res.status(400).json({
        success: false,
        error: 'This requisition has already been withdrawn.',
      });
    }
    if (currentStatus !== 'Pending Approval') {
      return res.status(400).json({
        success: false,
        error: `Only pending requisitions can be withdrawn (current status: ${currentStatus}).`,
      });
    }

    // Ownership or approver check when actor identity is present
    if (actor.hasActor && !isApproverActor(actor)) {
      const sameEmail =
        actor.email &&
        current.requesterEmail &&
        String(current.requesterEmail).toLowerCase() === actor.email.toLowerCase();
      const sameId = actor.id && current.requesterId && String(current.requesterId) === actor.id;
      if (!sameEmail && !sameId) {
        return res.status(403).json({
          success: false,
          error: 'Only the requester or an approver can withdraw this requisition.',
        });
      }
    }

    const now = new Date();
    const timestamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
      now.getMinutes()
    ).padStart(2, '0')}`;

    const logEntry = {
      id: `log-${Date.now()}-${randomUUID().slice(0, 6)}`,
      level: Number(current.currentLevel) >= 2 ? 2 : 1,
      action: 'Canceled',
      actorName: String(body.actorName || current.requesterName || 'Requester').trim().slice(0, 140),
      actorRole: String(body.actorRole || current.requesterRole || 'Staff').trim().slice(0, 140),
      reason: reason || 'Withdrawn by requester.',
      timestamp,
    };

    const updated = {
      ...current,
      status: 'Canceled',
      stage: 'Canceled',
      cancelReason: reason || 'Withdrawn by requester.',
      updatedAt: now.toISOString(),
      logs: [...(Array.isArray(current.logs) ? current.logs : []), logEntry],
    };

    const nextList = existing.map((item, i) => (i === idx ? updated : item));
    writeDatabase({ ...db, requisitions: nextList });

    return res.json({ success: true, requisition: updated });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to cancel requisition.' });
  }
});

app.delete('/api/requisitions/:id', (req: Request, res: Response) => {
  const id = String(req.params.id || '').trim();
  const db = readDatabase();
  const existing: any[] = Array.isArray((db as any).requisitions) ? (db as any).requisitions : [];
  const current = existing.find((r) => String(r?.id) === id);
  if (current) {
    const status = normalizeServerRequisitionStatus(current.status || current.stage);
    if (status === 'Approved') {
      return res.status(403).json({
        success: false,
        error: 'Approved requisitions cannot be deleted, edited, or withdrawn.',
      });
    }
  }
  return res.status(403).json({
    success: false,
    error: 'Requisitions cannot be deleted. Only pending requisitions can be withdrawn.',
  });
});

// Idempotent PocketBase mail collections bootstrap helper (server-only rules, non-blocking, clear diagnostics)
async function ensureMailCollections(
  pbUrl: string = POCKETBASE_URL,
  options?: { timeoutMs?: number }
): Promise<{
  ok: boolean;
  superuserAuthStatus: 'authenticated' | 'env_missing' | 'auth_failed';
  superuserError?: string;
  mailAccounts: {
    ok: boolean;
    status: 'created' | 'existing' | 'failed';
    created?: boolean;
    upToDate?: boolean;
    addedFields: string[];
    addedIndexes: string[];
    rulesUpdated?: boolean;
    missingFields: string[];
    warnings?: string[];
    error?: string;
  } | null;
  emailMessages: {
    ok: boolean;
    status: 'created' | 'existing' | 'failed';
    created?: boolean;
    upToDate?: boolean;
    addedFields: string[];
    addedIndexes: string[];
    rulesUpdated?: boolean;
    missingFields: string[];
    warnings?: string[];
    error?: string;
  } | null;
}> {
  const cleanUrl = String(pbUrl || POCKETBASE_URL).replace(/\/+$/, '');
  const timeoutMs = options?.timeoutMs ?? 6000;
  const adminEmail = String(
    process.env.POCKETBASE_ADMIN_EMAIL || process.env.PB_ADMIN_EMAIL || ''
  ).trim();
  const adminPassword = String(
    process.env.POCKETBASE_ADMIN_PASSWORD || process.env.PB_ADMIN_PASSWORD || ''
  ).trim();

  if (!adminEmail || !adminPassword) {
    return {
      ok: false,
      superuserAuthStatus: 'env_missing',
      superuserError:
        'POCKETBASE_ADMIN_EMAIL and POCKETBASE_ADMIN_PASSWORD are not configured on the server.',
      mailAccounts: null,
      emailMessages: null,
    };
  }

  const scopedPbRequest = async <T = any>(
    apiPath: string,
    reqOpts: { method?: string; token?: string; body?: any; timeoutMs?: number } = {}
  ): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> => {
    if (cleanUrl === POCKETBASE_URL) {
      return pbRequest<T>(apiPath, reqOpts);
    }
    const effectiveTimeoutMs =
      typeof reqOpts.timeoutMs === 'number' && Number.isFinite(reqOpts.timeoutMs) && reqOpts.timeoutMs > 0
        ? reqOpts.timeoutMs
        : timeoutMs;
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), effectiveTimeoutMs);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const normalizedToken = String(reqOpts.token || '').replace(/^Bearer\s+/i, '').trim();
      if (normalizedToken) headers.Authorization = normalizedToken;
      const res = await fetch(`${cleanUrl}${apiPath}`, {
        method: reqOpts.method || 'GET',
        headers,
        body: reqOpts.body !== undefined ? JSON.stringify(reqOpts.body) : undefined,
        signal: controller.signal,
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          data: json,
          error: json?.message || `PocketBase request failed (HTTP ${res.status})`,
        };
      }
      return { ok: true, status: res.status, data: json };
    } catch (err: any) {
      return {
        ok: false,
        status: 0,
        data: null,
        error: err?.name === 'AbortError' ? `Timed out after ${effectiveTimeoutMs}ms.` : err?.message || 'Network error.',
      };
    } finally {
      clearTimeout(tid);
    }
  };

  let suToken: string | null = null;
  let lastAuthErr = '';
  if (cleanUrl === POCKETBASE_URL) {
    suToken = await getPbSuperuserToken({ timeoutMs });
  }
  if (!suToken) {
    for (const endpoint of [
      '/api/collections/_superusers/auth-with-password',
      '/api/admins/auth-with-password',
    ]) {
      const authRes = await scopedPbRequest<any>(endpoint, {
        method: 'POST',
        body: { identity: adminEmail, password: adminPassword },
        timeoutMs,
      });
      if (authRes.ok && authRes.data?.token) {
        suToken = String(authRes.data.token).replace(/^Bearer\s+/i, '').trim();
        if (cleanUrl === POCKETBASE_URL) {
          cachedPbSuperuserToken = { token: suToken, expiresAt: Date.now() + 10 * 60 * 1000 };
        }
        break;
      }
      lastAuthErr = authRes.error || `HTTP ${authRes.status}`;
    }
  }

  if (!suToken) {
    return {
      ok: false,
      superuserAuthStatus: 'auth_failed',
      superuserError: `PocketBase _superusers authentication failed on ${cleanUrl} (${lastAuthErr || 'invalid credentials'}).`,
      mailAccounts: null,
      emailMessages: null,
    };
  }

  const mailBoot = await bootstrapMailCollections(scopedPbRequest, suToken, { timeoutMs });
  if (mailBoot.mailAccounts?.ok) knownMissingPbCollections.delete('mail_accounts');
  if (mailBoot.emailMessages?.ok) knownMissingPbCollections.delete('email_messages');

  return {
    ok: mailBoot.ok,
    superuserAuthStatus: 'authenticated',
    mailAccounts: mailBoot.mailAccounts,
    emailMessages: mailBoot.emailMessages,
  };
}

// Super-Admin-Only cPanel IMAP/SMTP Mail Module (/api/mail/*)
app.use(
  '/api/mail',
  createMailRouter({
    pbRequest,
    pbListCollectionWithMeta,
    getPbSuperuserToken,
    ensureMailCollections,
    readDatabase,
    writeDatabase,
    pocketbaseUrl: POCKETBASE_URL,
    clearMissingCollection: (collectionName: string) => {
      if (collectionName) knownMissingPbCollections.delete(collectionName);
    },
    verifyStrictSuperAdmin: async (req: Request) => {
      const bearerToken = extractBearerToken(req);
      if (!bearerToken) {
        return {
          ok: false,
          status: 401,
          error: 'Authentication required to access Firm Mail.',
        };
      }
      const verified = await pbVerifyUserToken(bearerToken);
      if (!verified) {
        return {
          ok: false,
          status: 401,
          error: 'Session expired or invalid. Please sign in again.',
        };
      }
      const roleMeta = resolveCanonicalRole(
        verified.role_id || verified.role,
        verified.role_title,
        verified.is_super_admin,
        verified.email
      );
      const email = String(verified.email || '').trim().toLowerCase();
      const isStrictSuper = Boolean(roleMeta.isSuperAdmin) && email !== 'charlesmuhumuza@mkadvocates.ug';
      if (!isStrictSuper) {
        return {
          ok: false,
          status: 403,
          error: 'Access denied. Firm Mail is restricted exclusively to the Super Admin.',
        };
      }
      return {
        ok: true,
        status: 200,
        token: bearerToken,
        user: {
          id: String(verified.id || ''),
          email,
          name: String(verified.full_name || verified.name || email || 'Super Admin').trim(),
        },
      };
    },
  })
);

// Ensure any unmatched /api/* request returns JSON 404 before static/Vite SPA fallback
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ success: false, error: 'API endpoint not found.' });
});

// Non-blocking, fail-soft background PocketBase schema sync (never blocks or crashes HTTP startup)
async function runStartupPocketBaseSync(): Promise<void> {
  const STARTUP_PB_TIMEOUT_MS = 5000;
  try {
    // Run idempotent mail collection bootstrap with 1 short retry on transient failures
    const runMailEnsure = async () => {
      let result = await ensureMailCollections(POCKETBASE_URL, { timeoutMs: STARTUP_PB_TIMEOUT_MS });
      if (!result.ok && result.superuserAuthStatus === 'authenticated') {
        await new Promise((r) => setTimeout(r, 1500));
        result = await ensureMailCollections(POCKETBASE_URL, { timeoutMs: STARTUP_PB_TIMEOUT_MS });
      }
      if (result.superuserAuthStatus !== 'authenticated') {
        console.warn(
          `[MK Central Core] Mail collections not auto-provisioned (${result.superuserAuthStatus}): ${result.superuserError || 'configure POCKETBASE_ADMIN_EMAIL & POCKETBASE_ADMIN_PASSWORD'}`
        );
      } else {
        const accLabel = result.mailAccounts?.ok
          ? `${result.mailAccounts.status}${result.mailAccounts.upToDate ? ' (ready)' : ''}`
          : `failed (${result.mailAccounts?.error || 'unknown error'})`;
        const msgLabel = result.emailMessages?.ok
          ? `${result.emailMessages.status}${result.emailMessages.upToDate ? ' (ready)' : ''}`
          : `failed (${result.emailMessages?.error || 'unknown error'})`;
        console.log(
          `[MK Central Core] Mail PocketBase collections status — mail_accounts: ${accLabel}, email_messages: ${msgLabel}`
        );
      }
    };

    const suToken = await getPbSuperuserToken({ timeoutMs: STARTUP_PB_TIMEOUT_MS });
    if (!suToken) {
      await runMailEnsure();
      return;
    }

    await Promise.allSettled([
      syncFirmBranchesToPocketBase({ token: suToken, onlyIfMissing: true }),
      bootstrapFtbMortgagesCollection(suToken, { timeoutMs: STARTUP_PB_TIMEOUT_MS }),
      bootstrapOpbMortgagesCollection(suToken, { timeoutMs: STARTUP_PB_TIMEOUT_MS }),
      bootstrapMortgageAccessRequestsCollection(suToken, { timeoutMs: STARTUP_PB_TIMEOUT_MS }),
      runMailEnsure(),
    ]);

    const bootstrapTempPassword = String(
      process.env.BARBARA_TEMP_PASSWORD || process.env.FINANCE_ADMIN_TEMP_PASSWORD || ''
    ).trim();
    if (bootstrapTempPassword.length >= 8) {
      await ensureFinanceAdminUserProvisioned({
        temporaryPassword: bootstrapTempPassword,
        mustChangePassword: true,
        token: suToken,
        onlyIfMissing: true,
      }).catch(() => null);
    }
  } catch (err: any) {
    console.warn(
      '[MK Central Core] Background PocketBase startup sync skipped:',
      err?.message || err
    );
  }
}

// Dev vs Prod Vite Integration
async function start() {
  app.use(express.static(path.resolve(__dirname, 'public')));
  const distDir = path.resolve(__dirname, 'dist');
  const shouldServeBuiltDist =
    fs.existsSync(distDir) &&
    (process.env.NODE_ENV === 'production' ||
      Boolean(process.env.K_SERVICE) ||
      process.env.NODE_ENV !== 'development');

  if (shouldServeBuiltDist) {
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (req: Request, res: Response) => {
      const cleanPath = (req.path || '').toLowerCase();
      if (
        cleanPath.startsWith('/assets/') ||
        /\.(js|mjs|css|map|wasm|woff2?|ttf|eot)$/.test(cleanPath)
      ) {
        res.status(404).setHeader('Cache-Control', 'no-store').end();
        return;
      }
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    // Mount Vite middleware in development
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    // When DISABLE_HMR=true disables file watching (`watch: null`), Vite's in-memory
    // moduleGraph would otherwise keep serving stale transforms across page reloads.
    // On-demand mtime invalidation ensures every edited file reflects immediately on refresh.
    const seenMtimes = new Map<string, number>();
    app.use((req, res, next) => {
      const cleanUrl = (req.url || '').split('?')[0];
      if (cleanUrl === '/' || cleanUrl.endsWith('.html') || cleanUrl.startsWith('/src/')) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        delete req.headers['if-none-match'];
        delete req.headers['if-modified-since'];
      }

      if (cleanUrl.startsWith('/src/')) {
        const absFile = path.resolve(__dirname, cleanUrl.slice(1));
        try {
          if (fs.existsSync(absFile)) {
            const mtime = fs.statSync(absFile).mtimeMs;
            const prevMtime = seenMtimes.get(absFile);
            if (prevMtime !== mtime) {
              const mods = vite.moduleGraph.getModulesByFile(absFile);
              if (mods) {
                mods.forEach((mod) => vite.moduleGraph.invalidateModule(mod));
              }
              seenMtimes.set(absFile, mtime);
            }
          }
        } catch {
          // ignore stat errors for virtual modules
        }
      }
      next();
    });

    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[MK Central Core] Server running on http://0.0.0.0:${PORT}`);
    setImmediate(() => {
      void runStartupPocketBaseSync();
    });
  });
}

start().catch((err) => {
  console.error('Fatal server boot failure:', err);
  process.exit(1);
});
