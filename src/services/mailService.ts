import { getPbAuthToken } from '../lib/pocketbase';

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
  sent_folder?: string;
  drafts_folder?: string;
  trash_folder?: string;
  archive_folder?: string;
  sync_window_days: number;
  synced_from_date?: string;
  oldest_synced_date?: string;
  last_synced_at?: string;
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

async function mailApiFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getPbAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`/api/mail${path}`, {
    ...init,
    headers,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.success === false) {
    throw new Error(data?.error || `Mail request failed (HTTP ${res.status})`);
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

export function sanitizeEmailHtmlClient(rawHtml: string): string {
  return String(rawHtml || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[\s\S]*?>/gi, '')
    .replace(/<form[\s\S]*?<\/form>/gi, '')
    .replace(/<base[\s\S]*?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(['"])\s*(javascript:|vbscript:|data:text\/html)[^'"]*\2/gi, '$1="#"');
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
  img { max-width: 100%; height: auto; }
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
  async listAccounts(): Promise<MailAccount[]> {
    const res = await mailApiFetch<{ accounts: MailAccount[] }>('/accounts');
    return Array.isArray(res.accounts) ? res.accounts : [];
  },

  async saveAccount(input: SaveMailAccountInput): Promise<MailAccount> {
    const res = await mailApiFetch<{ account: MailAccount }>('/accounts', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.account;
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
    const token = getPbAuthToken();
    const res = await fetch(`/api/mail/accounts/${encodeURIComponent(accountId)}/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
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
    const token = getPbAuthToken();
    const res = await fetch(
      `/api/mail/messages/${encodeURIComponent(messageId)}/attachments/${index}`,
      {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }
    );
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
