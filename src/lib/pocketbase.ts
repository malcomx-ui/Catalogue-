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

const SYNTHETIC_ID_PREFIXES = ['local-', 'case-', 'mort-', 'user-', 'br-', 'hr-', 'ann-', 'req-'];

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
  const msg = String(err?.message || err?.response?.message || '').toLowerCase();
  return (
    status === 404 ||
    msg.includes('missing collection context') ||
    msg.includes("the requested resource wasn't found") ||
    msg.includes('not found')
  );
}

export function formatPocketBaseError(err: any, fallback = 'Request failed'): string {
  if (!err) return fallback;
  const status = Number(err?.status ?? err?.response?.code ?? 0);
  const rawMsg = String(err?.response?.message || err?.message || '').trim();
  const dataErrors = err?.response?.data;

  if (status === 400 && rawMsg.toLowerCase().includes('failed to authenticate')) {
    return 'Invalid email or password. Please verify your credentials and try again.';
  }

  if (dataErrors && typeof dataErrors === 'object') {
    const fieldMessages = Object.entries(dataErrors)
      .map(([field, detail]: [string, any]) => {
        const msg = detail?.message || String(detail || '');
        return msg ? `${field}: ${msg}` : '';
      })
      .filter(Boolean);
    if (fieldMessages.length > 0) {
      return fieldMessages.join(' | ');
    }
  }

  return rawMsg || fallback;
}

export function escapePbFilterValue(val: string): string {
  return String(val || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export async function safePbGetFullList<T = any>(
  collection: string,
  options?: { sort?: string; filter?: string }
): Promise<{ data: T[]; error: any | null; missingCollection?: boolean }> {
  try {
    const records = await pb.collection(collection).getFullList(options);
    return { data: (records as unknown as T[]) || [], error: null };
  } catch (err: any) {
    if (isMissingCollectionError(err)) {
      return { data: [], error: null, missingCollection: true };
    }
    const status = Number(err?.status ?? err?.response?.code ?? 0);
    if (status === 400 && options?.sort) {
      try {
        const retryOptions = options.filter ? { filter: options.filter } : undefined;
        const records = await pb.collection(collection).getFullList(retryOptions);
        return { data: (records as unknown as T[]) || [], error: null };
      } catch (retryErr: any) {
        if (isMissingCollectionError(retryErr)) {
          return { data: [], error: null, missingCollection: true };
        }
        return { data: [], error: retryErr };
      }
    }
    return { data: [], error: err };
  }
}

export async function safePbCreate<T = any>(
  collection: string,
  payload: Record<string, any>
): Promise<{ data: T | null; error: any | null }> {
  try {
    const record = await pb.collection(collection).create(payload);
    return { data: record as unknown as T, error: null };
  } catch (err: any) {
    return { data: null, error: err };
  }
}

export async function safePbUpdate<T = any>(
  collection: string,
  id: string,
  payload: Record<string, any>
): Promise<{ data: T | null; error: any | null }> {
  try {
    const record = await pb.collection(collection).update(id, payload);
    return { data: record as unknown as T, error: null };
  } catch (err: any) {
    return { data: null, error: err };
  }
}

export async function safePbDelete(
  collection: string,
  id: string
): Promise<{ success: boolean; error: any | null }> {
  try {
    await pb.collection(collection).delete(id);
    return { success: true, error: null };
  } catch (err: any) {
    return { success: false, error: err };
  }
}

export default pb;
