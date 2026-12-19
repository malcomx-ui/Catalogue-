import { pb, getPbAuthToken } from '../lib/pocketbase';

export const PB_MAIL_ACCOUNTS_COLLECTION = 'mail_accounts';
export const PB_EMAIL_MESSAGES_COLLECTION = 'email_messages';

export type MailFolder =
  | 'inbox'
  | 'unread'
  | 'starred'
  | 'flagged'
  | 'attachments'
  | 'linked'
  | 'snoozed'
  | 'scheduled'
  | 'sent'
  | 'drafts'
  | 'archive'
  | 'trash';

export type LinkedMortgageCollection =
  | 'ftb_mortgages'
  | 'opb_mortgages'
  | 'centenary_mortgage_cases'
  | '';

export type BulkMailAction =
  | 'mark_read'
  | 'mark_unread'
  | 'star'
  | 'unstar'
  | 'flag'
  | 'unflag'
  | 'archive'
  | 'unarchive'
  | 'snooze'
  | 'unsnooze'
  | 'move'
  | 'delete'
  | 'permanent_delete';

export interface MailAttachmentItem {
  index: number;
  filename: string;
  contentType: string;
  size: number;
  cid?: string;
}

export interface MailFolderCursor {
  remoteFolder: string;
  highestUid?: number;
  lowestUid?: number;
  lastSyncedAt?: string;
  fetchedTotal?: number;
}

export type SuperuserAuthStatus = 'authenticated' | 'env_missing' | 'auth_failed';

export interface CollectionBootstrapDetail {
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
}

export interface MailStorageStatus {
  backend: 'pocketbase' | 'missing_collections' | 'auth_blocked' | 'unreachable';
  pocketbaseUrl: string;
  pocketbaseAdminUrl: string;
  mailAccountsReady: boolean;
  emailMessagesReady: boolean;
  missingCollections: string[];
  missingFields: {
    mail_accounts: string[];
    email_messages: string[];
  };
  hasSchemaDrift: boolean;
  hasSuperuserAuth: boolean;
  superuserConfigured: boolean;
  superuserAuthStatus: SuperuserAuthStatus;
  superuserError?: string;
  hasStableEncryptionKey: boolean;
  encryptionKeySource:
    | 'MAIL_ENCRYPTION_KEY'
    | 'POCKETBASE_ADMIN_PASSWORD'
    | 'APP_SECRET'
    | 'ephemeral';
  lastError?: string;
  message: string;
  schemaImportJson: Array<Record<string, any>>;
}

export interface MailBootstrapResponse {
  success: boolean;
  provisioned: boolean;
  ready: boolean;
  superuserAuthStatus?: SuperuserAuthStatus;
  superuserError?: string;
  storage: MailStorageStatus;
  bootstrapResult?: {
    ok: boolean;
    mailAccounts: CollectionBootstrapDetail | null;
    emailMessages: CollectionBootstrapDetail | null;
  } | null;
  collections?: {
    mail_accounts: CollectionBootstrapDetail;
    email_messages: CollectionBootstrapDetail;
  };
  missingCollections?: string[];
  missingFields?: {
    mail_accounts: string[];
    email_messages: string[];
  };
  schemaImportJson?: Array<Record<string, any>>;
  error?: string;
}

export interface MailAccount {
  id: string;
  owner_user_id: string;
  owner_email: string;
  display_name: string;
  email_address: string;
  imap_host: string;
  imap_port: number;
  imap_secure: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  username: string;
  has_password: boolean;
  needs_password_reentry?: boolean;
  sent_folder?: string;
  drafts_folder?: string;
  trash_folder?: string;
  archive_folder?: string;
  sync_window_days: number;
  synced_from_date?: string;
  oldest_synced_date?: string;
  last_synced_at?: string;
  folder_cursors_json?: Record<string, MailFolderCursor>;
  is_active: boolean;
  signature_html?: string;
  signature_text?: string;
  signature_enabled_compose?: boolean;
  signature_enabled_reply_forward?: boolean;
  is_default_account?: boolean;
  created?: string;
  updated?: string;
}

export interface MailAccountSettingsPayload {
  accountId: string;
  display_name?: string;
  signature_html: string;
  signature_text?: string;
  signature_enabled_compose: boolean;
  signature_enabled_reply_forward: boolean;
  is_default_account?: boolean;
}

export interface MailSettingsResponse {
  defaultAccountId: string;
  activeAccountId: string;
  accounts: MailAccount[];
  settings: {
    accountId: string;
    email_address: string;
    display_name: string;
    signature_html: string;
    signature_text: string;
    signature_enabled_compose: boolean;
    signature_enabled_reply_forward: boolean;
    is_default_account: boolean;
  } | null;
}

export interface SaveMailAccountInput {
  id?: string;
  display_name?: string;
  email_address: string;
  imap_host: string;
  imap_port: number;
  imap_secure: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  username: string;
  password?: string;
  sync_window_days?: number;
  is_default_account?: boolean;
}

export interface EmailMessage {
  id: string;
  account_id: string;
  owner_user_id: string;
  folder: 'inbox' | 'sent' | 'drafts' | 'scheduled' | 'archive' | 'trash';
  remote_folder?: string;
  imap_uid?: number;
  message_id: string;
  thread_id: string;
  thread_count?: number;
  in_reply_to?: string;
  references?: string;
  from_name: string;
  from_email: string;
  to_addresses: string;
  cc_addresses?: string;
  bcc_addresses?: string;
  subject: string;
  snippet: string;
  text_body: string;
  html_body: string;
  date_sent: string;
  is_read: boolean;
  is_starred: boolean;
  is_flagged?: boolean;
  is_archived: boolean;
  is_trashed: boolean;
  snoozed_until?: string;
  scheduled_send_at?: string;
  schedule_status?: '' | 'scheduled' | 'sent' | 'cancelled' | 'failed';
  has_attachments: boolean;
  attachments_json?: MailAttachmentItem[];
  linked_case_id?: string;
  linked_case_label?: string;
  linked_mortgage_id?: string;
  linked_mortgage_collection?: LinkedMortgageCollection;
  linked_mortgage_label?: string;
  created?: string;
  updated?: string;
}

export interface MailFolderCounts {
  inbox: number;
  inboxUnread: number;
  unread: number;
  starred: number;
  flagged: number;
  attachments: number;
  linked: number;
  snoozed: number;
  scheduled: number;
  sent: number;
  drafts: number;
  archive: number;
  trash: number;
}

export interface MailListResponse {
  items: EmailMessage[];
  page: number;
  perPage: number;
  totalItems: number;
  totalPages: number;
  counts: MailFolderCounts;
}

export interface MailSyncResult {
  fetchedCount: number;
  skippedDuplicates: number;
  failedPersistCount?: number;
  isInitialSync?: boolean;
  syncedFromDate?: string;
  oldestSyncedDate?: string;
  lastSyncedAt?: string;
  windowStart?: string;
  windowEnd?: string;
  hasMore?: boolean;
  account?: MailAccount;
}

export interface MailUploadAttachment {
  filename: string;
  contentType: string;
  size: number;
  contentBase64: string;
}

export interface SendMailPayload {
  accountId?: string;
  draftId?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  text_body: string;
  html_body?: string;
  in_reply_to?: string;
  references?: string;
  scheduled_send_at?: string;
  attachments?: MailUploadAttachment[];
  linked_case_id?: string;
  linked_case_label?: string;
  linked_mortgage_id?: string;
  linked_mortgage_collection?: LinkedMortgageCollection;
  linked_mortgage_label?: string;
}

export interface MailLinkTargetCase {
  id: string;
  label: string;
  subtitle: string;
}

export interface MailLinkTargetMortgage {
  id: string;
  collection: 'ftb_mortgages' | 'opb_mortgages' | 'centenary_mortgage_cases';
  bank: string;
  label: string;
  subtitle: string;
}

export interface MailLinkTargetsResponse {
  cases: MailLinkTargetCase[];
  mortgages: MailLinkTargetMortgage[];
}

function getEffectiveMailAuthToken(): string {
  const fromStore = getPbAuthToken();
  if (fromStore) return fromStore;
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem('pocketbase_auth');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.token === 'string' && parsed.token.trim()) {
          return parsed.token.trim();
        }
      }
    } catch {
      // Ignore storage parse failures
    }
  }
  return '';
}

let inFlightAuthRefresh: Promise<boolean> | null = null;

async function tryRefreshPbSessionOnce(): Promise<boolean> {
  if (inFlightAuthRefresh) return inFlightAuthRefresh;
  inFlightAuthRefresh = (async () => {
    try {
      if (!pb.authStore.token) return false;
      await pb.collection('users').authRefresh();
      return Boolean(pb.authStore.token);
    } catch {
      return false;
    } finally {
      inFlightAuthRefresh = null;
    }
  })();
  return inFlightAuthRefresh;
}

export interface MailApiError extends Error {
  status?: number;
  storage?: MailStorageStatus;
}

async function mailApiFetch<T = any>(
  path: string,
  init: RequestInit = {},
  attempt = 0
): Promise<T> {
  const token = getEffectiveMailAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`/api/mail${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (res.status === 401 && attempt === 0 && (token || pb.authStore.token)) {
    const refreshed = await tryRefreshPbSessionOnce();
    if (refreshed) {
      return mailApiFetch<T>(path, init, 1);
    }
  }

  const data = await res.json().catch(() => null);
  if (!res.ok || data?.success === false) {
    const err: MailApiError = new Error(
      data?.error || `Mail request failed (HTTP ${res.status})`
    );
    err.status = res.status;
    if (data?.storage) {
      err.storage = data.storage as MailStorageStatus;
    }
    throw err;
  }
  return data as T;
}

export function formatBytesCompact(bytes?: number): string {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const SAFE_DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i;
const SAFE_HTTPS_URL_RE = /^https:\/\/[^\s"'<>\\]+$/i;
const SAFE_CID_URL_RE = /^cid:[a-z0-9._@+-]+$/i;

function escapeHtmlAttr(val: string): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function isSafeMailImageSrc(rawSrc: string, allowCid = false): boolean {
  const src = String(rawSrc || '').trim();
  if (!src || src.length > 900_000) return false;
  if (SAFE_HTTPS_URL_RE.test(src)) return true;
  if (SAFE_DATA_IMAGE_RE.test(src)) return true;
  if (allowCid && SAFE_CID_URL_RE.test(src)) return true;
  return false;
}

function sanitizeInlineStyleValue(rawStyle: string): string {
  const cleaned = String(rawStyle || '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/url\s*\([^)]*\)/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/vbscript\s*:/gi, '')
    .replace(/@import/gi, '')
    .replace(/-moz-binding/gi, '')
    .trim();
  return cleaned.slice(0, 600);
}

function sanitizeImgElementTag(tagHtml: string, allowCid = false): string {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(tagHtml)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = value;
  }

  let src = String(attrs.src || '').trim().replace(/\s+/g, '');
  if (/^data:image\/jpg;base64,/i.test(src)) {
    src = src.replace(/^data:image\/jpg;base64,/i, 'data:image/jpeg;base64,');
  }
  if (!isSafeMailImageSrc(src, allowCid)) {
    return '';
  }

  const outAttrs: string[] = [`src="${escapeHtmlAttr(src)}"`];

  const alt = String(attrs.alt || '').trim().slice(0, 180);
  outAttrs.push(`alt="${escapeHtmlAttr(alt || 'Embedded image')}"`);

  if (attrs.width && /^\d{1,4}(px|%)?$/i.test(attrs.width.trim())) {
    outAttrs.push(`width="${escapeHtmlAttr(attrs.width.trim())}"`);
  }
  if (attrs.height && /^\d{1,4}(px|%)?$/i.test(attrs.height.trim())) {
    outAttrs.push(`height="${escapeHtmlAttr(attrs.height.trim())}"`);
  }

  const safeStyle = sanitizeInlineStyleValue(attrs.style || '');
  if (safeStyle) {
    outAttrs.push(`style="${escapeHtmlAttr(safeStyle)}"`);
  }

  outAttrs.push('referrerpolicy="no-referrer"');
  return `<img ${outAttrs.join(' ')} />`;
}

export function sanitizeEmailHtmlClient(rawHtml: string, options?: { stripStyles?: boolean }): string {
  let html = String(rawHtml || '');
  if (!html) return '';

  html = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[\s\S]*?>/gi, '')
    .replace(/<applet[\s\S]*?<\/applet>/gi, '')
    .replace(/<form[\s\S]*?<\/form>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/<math[\s\S]*?<\/math>/gi, '')
    .replace(/<base[\s\S]*?>/gi, '')
    .replace(/<meta[\s\S]*?>/gi, '')
    .replace(/<link[\s\S]*?>/gi, '');

  if (options?.stripStyles) {
    html = html.replace(/<style[\s\S]*?<\/style>/gi, '');
  }

  // Strip inline event handlers
  html = html.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Sanitize every <img> tag explicitly (preserving safe HTTPS and base64 raster data URIs)
  html = html.replace(/<img\b[^>]*>/gi, (imgTag) =>
    sanitizeImgElementTag(imgTag, !options?.stripStyles)
  );

  // Validate href attributes (allow only https, http, mailto, tel, or #)
  html = html.replace(
    /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (_full, dVal, sVal, uVal) => {
      const val = String(dVal ?? sVal ?? uVal ?? '').trim();
      if (/^(https?:\/\/|mailto:|tel:|#)/i.test(val)) {
        return `href="${escapeHtmlAttr(val)}"`;
      }
      return 'href="#"';
    }
  );

  // Neutralize unsafe src on any remaining non-img elements
  html = html.replace(
    /(<(?!img\b)[a-z0-9:-]+[^>]*?)\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    '$1'
  );

  // Clean dangerous CSS expressions inside style attributes
  html = html.replace(
    /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (_full, dVal, sVal) => {
      const safe = sanitizeInlineStyleValue(dVal ?? sVal ?? '');
      return safe ? `style="${escapeHtmlAttr(safe)}"` : '';
    }
  );

  return html;
}

export function sanitizeSignatureHtmlClient(rawHtml: string): string {
  return sanitizeEmailHtmlClient(rawHtml, { stripStyles: true }).slice(0, 900_000).trim();
}

export function htmlToPlainText(rawHtml: string): string {
  return String(rawHtml || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function plainTextToHtml(text: string): string {
  const escaped = String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped.replace(/\n/g, '<br />');
}

export function buildSandboxedEmailDocument(rawHtml: string, isDark: boolean): string {
  const cleaned = sanitizeEmailHtmlClient(rawHtml);

  const textColor = isDark ? '#e2e8f0' : '#1d2d3e';
  const bgColor = isDark ? '#0f172a' : '#ffffff';
  const linkColor = isDark ? '#60a5fa' : '#0070F2';

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data: cid:; style-src 'unsafe-inline'; font-src https: data:;" />
<base target="_blank" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    background: ${bgColor};
    color: ${textColor};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    font-size: 14px;
    line-height: 1.6;
    word-break: break-word;
    overflow-wrap: anywhere;
  }
  img { max-width: 100%; height: auto; display: inline-block; }
  a { color: ${linkColor}; }
  pre, code { white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
  blockquote {
    margin: 8px 0;
    padding-left: 12px;
    border-left: 2px solid ${isDark ? '#334155' : '#cbd5e1'};
    color: ${isDark ? '#94a3b8' : '#475569'};
  }
  hr { border: none; border-top: 1px solid ${isDark ? '#334155' : '#e2e8f0'}; margin: 12px 0; }
  table { max-width: 100%; border-collapse: collapse; }
</style>
</head>
<body>${cleaned}</body>
</html>`;
}

export const MailService = {
  async listAccountsWithMeta(): Promise<{
    accounts: MailAccount[];
    fromPocketBase: boolean;
    storage?: MailStorageStatus;
  }> {
    const res = await mailApiFetch<{
      accounts?: MailAccount[];
      fromPocketBase?: boolean;
      storage?: MailStorageStatus;
    }>('/accounts');
    return {
      accounts: Array.isArray(res.accounts) ? res.accounts : [],
      fromPocketBase: Boolean(res.fromPocketBase),
      storage: res.storage,
    };
  },

  async listAccounts(): Promise<MailAccount[]> {
    const res = await MailService.listAccountsWithMeta();
    return res.accounts;
  },

  async saveAccountWithMeta(
    input: SaveMailAccountInput
  ): Promise<{ account: MailAccount; storage?: MailStorageStatus }> {
    const res = await mailApiFetch<{ account: MailAccount; storage?: MailStorageStatus }>(
      '/accounts',
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
    return { account: res.account, storage: res.storage };
  },

  async saveAccount(input: SaveMailAccountInput): Promise<MailAccount> {
    const res = await MailService.saveAccountWithMeta(input);
    return res.account;
  },

  async getStorageStatus(): Promise<MailStorageStatus> {
    const res = await mailApiFetch<{ storage: MailStorageStatus }>('/storage-status');
    return res.storage;
  },

  async bootstrapStorage(): Promise<MailBootstrapResponse> {
    const run = async (attempt = 0): Promise<Response> => {
      const token = getEffectiveMailAuthToken();
      const response = await fetch('/api/mail/bootstrap', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      if (response.status === 401 && attempt === 0 && (token || pb.authStore.token)) {
        const refreshed = await tryRefreshPbSessionOnce();
        if (refreshed) return run(1);
      }
      return response;
    };
    const res = await run();
    const data = await res.json().catch(() => null);
    if (!data?.storage) {
      throw new Error(data?.error || `PocketBase bootstrap failed (HTTP ${res.status})`);
    }
    return {
      success: Boolean(res.ok && data.success !== false),
      provisioned: Boolean(data.provisioned),
      ready: Boolean(data.ready),
      superuserAuthStatus: data.superuserAuthStatus,
      superuserError: data.superuserError,
      storage: data.storage as MailStorageStatus,
      bootstrapResult: data.bootstrapResult ?? null,
      collections: data.collections,
      missingCollections: data.missingCollections,
      missingFields: data.missingFields,
      schemaImportJson: data.schemaImportJson,
      error: data.error,
    };
  },

  async getSettings(accountId?: string): Promise<MailSettingsResponse> {
    const qs = accountId ? `?accountId=${encodeURIComponent(accountId)}` : '';
    return mailApiFetch<MailSettingsResponse>(`/settings${qs}`);
  },

  async saveSettings(
    payload: MailAccountSettingsPayload
  ): Promise<{ account: MailAccount; accounts: MailAccount[] }> {
    return mailApiFetch<{ account: MailAccount; accounts: MailAccount[] }>('/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async testAccount(accountId: string): Promise<{
    success: boolean;
    imap: { ok: boolean; error?: string };
    smtp: { ok: boolean; error?: string };
    detectedFolders?: Record<string, string | null>;
  }> {
    const run = async (attempt = 0): Promise<Response> => {
      const token = getEffectiveMailAuthToken();
      const response = await fetch(`/api/mail/accounts/${encodeURIComponent(accountId)}/test`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      if (response.status === 401 && attempt === 0 && (token || pb.authStore.token)) {
        const refreshed = await tryRefreshPbSessionOnce();
        if (refreshed) return run(1);
      }
      return response;
    };
    const res = await run();
    const data = await res.json().catch(() => null);
    if (!data) {
      throw new Error(`Connection test failed (HTTP ${res.status})`);
    }
    if (!res.ok && res.status >= 400 && data?.error) {
      throw new Error(data.error);
    }
    return data;
  },

  async deleteAccount(accountId: string): Promise<void> {
    await mailApiFetch(`/accounts/${encodeURIComponent(accountId)}`, {
      method: 'DELETE',
    });
  },

  async syncNow(accountId?: string): Promise<MailSyncResult> {
    return mailApiFetch<MailSyncResult>('/sync', {
      method: 'POST',
      body: JSON.stringify({ accountId }),
    });
  },

  async loadOlderHistory(accountId?: string, chunkDays = 90): Promise<MailSyncResult> {
    return mailApiFetch<MailSyncResult>('/backfill', {
      method: 'POST',
      body: JSON.stringify({ accountId, chunkDays }),
    });
  },

  async listMessages(params: {
    accountId?: string;
    folder?: MailFolder;
    q?: string;
    page?: number;
    perPage?: number;
  }): Promise<MailListResponse> {
    const qs = new URLSearchParams();
    if (params.accountId) qs.set('accountId', params.accountId);
    if (params.folder) qs.set('folder', params.folder);
    if (params.q) qs.set('q', params.q);
    if (params.page) qs.set('page', String(params.page));
    if (params.perPage) qs.set('perPage', String(params.perPage));
    return mailApiFetch<MailListResponse>(`/messages?${qs.toString()}`);
  },

  async getMessage(id: string): Promise<{ message: EmailMessage; threadMessages: EmailMessage[] }> {
    return mailApiFetch<{ message: EmailMessage; threadMessages: EmailMessage[] }>(
      `/messages/${encodeURIComponent(id)}`
    );
  },

  async sendMail(
    payload: SendMailPayload
  ): Promise<{ message: EmailMessage; appendedToSent: boolean; scheduled?: boolean }> {
    return mailApiFetch<{ message: EmailMessage; appendedToSent: boolean; scheduled?: boolean }>(
      '/messages/send',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  async sendScheduledNow(id: string): Promise<{ message: EmailMessage; appendedToSent: boolean }> {
    return mailApiFetch<{ message: EmailMessage; appendedToSent: boolean }>(
      `/messages/${encodeURIComponent(id)}/send-scheduled`,
      { method: 'POST' }
    );
  },

  async cancelScheduled(id: string): Promise<{ draft: EmailMessage }> {
    return mailApiFetch<{ draft: EmailMessage }>(
      `/messages/${encodeURIComponent(id)}/cancel-schedule`,
      { method: 'POST' }
    );
  },

  async bulkAction(payload: {
    ids: string[];
    action: BulkMailAction;
    folder?: 'inbox' | 'archive' | 'trash';
    snoozed_until?: string;
  }): Promise<{ updatedCount: number }> {
    return mailApiFetch<{ updatedCount: number }>('/messages/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async saveDraft(
    payload: Partial<SendMailPayload> & { id?: string }
  ): Promise<{ draft: EmailMessage }> {
    return mailApiFetch<{ draft: EmailMessage }>('/drafts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async updateMessage(
    id: string,
    patch: Partial<
      Pick<
        EmailMessage,
        | 'is_read'
        | 'is_starred'
        | 'is_flagged'
        | 'is_archived'
        | 'is_trashed'
        | 'snoozed_until'
        | 'folder'
        | 'linked_case_id'
        | 'linked_case_label'
        | 'linked_mortgage_id'
        | 'linked_mortgage_collection'
        | 'linked_mortgage_label'
      >
    >
  ): Promise<EmailMessage> {
    const res = await mailApiFetch<{ message: EmailMessage }>(
      `/messages/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
    return res.message;
  },

  async deleteMessage(id: string, permanent = false): Promise<{ deleted: boolean }> {
    const qs = permanent ? '?permanent=true' : '';
    return mailApiFetch<{ deleted: boolean }>(
      `/messages/${encodeURIComponent(id)}${qs}`,
      { method: 'DELETE' }
    );
  },

  async downloadAttachment(messageId: string, index: number, filename: string): Promise<void> {
    const run = async (attempt = 0): Promise<Response> => {
      const token = getEffectiveMailAuthToken();
      const response = await fetch(
        `/api/mail/messages/${encodeURIComponent(messageId)}/attachments/${index}`,
        {
          credentials: 'include',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }
      );
      if (response.status === 401 && attempt === 0 && (token || pb.authStore.token)) {
        const refreshed = await tryRefreshPbSessionOnce();
        if (refreshed) return run(1);
      }
      return response;
    };
    const res = await run();
    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      throw new Error(errJson?.error || `Failed to download attachment (HTTP ${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || `attachment-${index + 1}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  },

  async searchLinkTargets(q = '', type: 'all' | 'cases' | 'mortgages' = 'all'): Promise<MailLinkTargetsResponse> {
    const qs = new URLSearchParams();
    if (q.trim()) qs.set('q', q.trim());
    if (type !== 'all') qs.set('type', type);
    return mailApiFetch<MailLinkTargetsResponse>(`/link-targets?${qs.toString()}`);
  },
};
