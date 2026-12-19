import express from 'express';
import type { Request, Response, Router } from 'express';
import crypto from 'crypto';
import net from 'net';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import type { SendMailOptions } from 'nodemailer';
import { simpleParser } from 'mailparser';

export const MAIL_ACCOUNTS_COLLECTION = 'mail_accounts';
export const EMAIL_MESSAGES_COLLECTION = 'email_messages';

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB per attachment
const MAX_TOTAL_ATTACHMENTS_BYTES = 20 * 1024 * 1024; // 20 MB per email
const MAX_STORED_INLINE_ATTACHMENT_BYTES = 2 * 1024 * 1024; // 2 MB inline base64 cache
const DEFAULT_SYNC_WINDOW_DAYS = 90;
const MAX_MESSAGES_PER_SYNC_FOLDER = 80;
const MAX_MESSAGES_PER_BACKFILL_CHUNK = 60;

export interface MailAttachmentMeta {
  index: number;
  filename: string;
  contentType: string;
  size: number;
  cid?: string;
  contentBase64?: string;
}

export interface MailAccountRecord {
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
  encrypted_password?: string;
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

export interface EmailMessageRecord {
  id: string;
  account_id: string;
  owner_user_id: string;
  folder: 'inbox' | 'sent' | 'drafts' | 'scheduled' | 'archive' | 'trash';
  remote_folder?: string;
  imap_uid?: number;
  message_id: string;
  thread_id: string;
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
  attachments_json?: MailAttachmentMeta[];
  linked_case_id?: string;
  linked_case_label?: string;
  linked_mortgage_id?: string;
  linked_mortgage_collection?: 'ftb_mortgages' | 'opb_mortgages' | 'centenary_mortgage_cases' | '';
  linked_mortgage_label?: string;
  thread_count?: number;
  created?: string;
  updated?: string;
}

export interface MailRouterDeps {
  pbRequest: <T = any>(
    apiPath: string,
    options?: { method?: string; token?: string; body?: any; timeoutMs?: number }
  ) => Promise<{ ok: boolean; status: number; data: T | null; error?: string }>;
  pbListCollectionWithMeta: <T = any>(
    collection: string,
    token?: string,
    queryParams?: Record<string, string>
  ) => Promise<{ items: T[]; ok: boolean; status: number }>;
  getPbSuperuserToken: (options?: { timeoutMs?: number }) => Promise<string | null>;
  verifyStrictSuperAdmin: (
    req: Request
  ) => Promise<{
    ok: boolean;
    status: number;
    error?: string;
    token?: string;
    user?: { id: string; email: string; name: string };
  }>;
  readDatabase: () => any;
  writeDatabase: (data: any) => boolean;
}

// ============================================================================
// Encryption (AES-256-GCM, Server-Side Only)
// ============================================================================

let runtimeFallbackKey: Buffer | null = null;

function getMailEncryptionKey(): Buffer {
  const configured = String(process.env.MAIL_ENCRYPTION_KEY || '').trim();
  if (configured) {
    return crypto.createHash('sha256').update(configured, 'utf8').digest();
  }
  const pbSecret = String(
    process.env.POCKETBASE_ADMIN_PASSWORD || process.env.PB_ADMIN_PASSWORD || ''
  ).trim();
  if (pbSecret) {
    return crypto
      .createHash('sha256')
      .update(`mk-mail-v1:${pbSecret}`, 'utf8')
      .digest();
  }
  if (!runtimeFallbackKey) {
    runtimeFallbackKey = crypto.randomBytes(32);
  }
  return runtimeFallbackKey;
}

function encryptMailSecret(plaintext: string): string {
  const clean = String(plaintext || '');
  if (!clean) return '';
  const key = getMailEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptMailSecret(ciphertext?: string | null): string {
  const raw = String(ciphertext || '').trim();
  if (!raw) return '';
  const parts = raw.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return '';
  try {
    const key = getMailEncryptionKey();
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const data = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

// ============================================================================
// SSRF & Host Validation + HTML Sanitization
// ============================================================================

function isBlockedPrivateIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (net.isIPv4(lower)) {
    const octets = lower.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(lower)) {
    if (
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:169.254.') ||
      lower.startsWith('::ffff:192.168.')
    ) {
      return true;
    }
    return false;
  }
  return false;
}

function validateMailHost(rawHost: string, label: string): { ok: boolean; host: string; error?: string } {
  const host = String(rawHost || '').trim().toLowerCase();
  if (!host) {
    return { ok: false, host: '', error: `${label} host is required.` };
  }
  if (host.length > 253 || /[\s/@:?#\\]/.test(host)) {
    return { ok: false, host: '', error: `${label} host contains invalid characters.` };
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return { ok: false, host: '', error: `${label} host cannot point to a local or internal address.` };
  }
  if (net.isIP(host)) {
    if (isBlockedPrivateIp(host)) {
      return { ok: false, host: '', error: `${label} IP address cannot be a private or loopback address.` };
    }
    return { ok: true, host };
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
    return { ok: false, host: '', error: `${label} must be a valid domain name (e.g. mail.mkadvocates.ug).` };
  }
  return { ok: true, host };
}

function validatePort(rawPort: unknown, fallback: number): number {
  const n = Number(rawPort);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return fallback;
  return n;
}

function sanitizeFilename(raw: string, fallback = 'attachment.bin'): string {
  const cleaned = String(raw || '')
    .replace(/[/\\?%*:|"<>]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  return cleaned || fallback;
}

const SAFE_DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i;
const SAFE_HTTPS_URL_RE = /^https:\/\/[^\s"'<>\\]+$/i;
const SAFE_CID_URL_RE = /^cid:[a-z0-9._@+-]+$/i;

function escapeHtmlAttrServer(val: string): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isSafeImageSrcServer(rawSrc: string, allowCid = false): boolean {
  const src = String(rawSrc || '').trim();
  if (!src || src.length > 900_000) return false;
  if (SAFE_HTTPS_URL_RE.test(src)) return true;
  if (SAFE_DATA_IMAGE_RE.test(src)) return true;
  if (allowCid && SAFE_CID_URL_RE.test(src)) return true;
  return false;
}

function sanitizeStyleValueServer(rawStyle: string): string {
  return String(rawStyle || '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/url\s*\([^)]*\)/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/vbscript\s*:/gi, '')
    .replace(/@import/gi, '')
    .replace(/-moz-binding/gi, '')
    .trim()
    .slice(0, 600);
}

function sanitizeImgTagServer(tagHtml: string, allowCid = false): string {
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
  if (!isSafeImageSrcServer(src, allowCid)) {
    return '';
  }

  const outAttrs: string[] = [`src="${escapeHtmlAttrServer(src)}"`];
  const alt = String(attrs.alt || '').trim().slice(0, 180);
  outAttrs.push(`alt="${escapeHtmlAttrServer(alt || 'Embedded image')}"`);

  if (attrs.width && /^\d{1,4}(px|%)?$/i.test(attrs.width.trim())) {
    outAttrs.push(`width="${escapeHtmlAttrServer(attrs.width.trim())}"`);
  }
  if (attrs.height && /^\d{1,4}(px|%)?$/i.test(attrs.height.trim())) {
    outAttrs.push(`height="${escapeHtmlAttrServer(attrs.height.trim())}"`);
  }

  const safeStyle = sanitizeStyleValueServer(attrs.style || '');
  if (safeStyle) {
    outAttrs.push(`style="${escapeHtmlAttrServer(safeStyle)}"`);
  }

  outAttrs.push('referrerpolicy="no-referrer"');
  return `<img ${outAttrs.join(' ')} />`;
}

function sanitizeEmailHtmlServer(rawHtml: string, options?: { stripStyles?: boolean; maxLen?: number }): string {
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

  html = html.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Preserve safe <img> tags (HTTPS URLs and data:image/png|jpeg|webp|gif;base64)
  html = html.replace(/<img\b[^>]*>/gi, (imgTag) =>
    sanitizeImgTagServer(imgTag, !options?.stripStyles)
  );

  // Validate href attributes
  html = html.replace(
    /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (_full, dVal, sVal, uVal) => {
      const val = String(dVal ?? sVal ?? uVal ?? '').trim();
      if (/^(https?:\/\/|mailto:|tel:|#)/i.test(val)) {
        return `href="${escapeHtmlAttrServer(val)}"`;
      }
      return 'href="#"';
    }
  );

  // Strip src on any non-img element
  html = html.replace(
    /(<(?!img\b)[a-z0-9:-]+[^>]*?)\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    '$1'
  );

  // Clean dangerous CSS inside style attributes
  html = html.replace(
    /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (_full, dVal, sVal) => {
      const safe = sanitizeStyleValueServer(dVal ?? sVal ?? '');
      return safe ? `style="${escapeHtmlAttrServer(safe)}"` : '';
    }
  );

  const maxLen = options?.maxLen ?? 1_500_000;
  return html.slice(0, maxLen);
}

function sanitizeSignatureHtmlServer(rawHtml: string): string {
  return sanitizeEmailHtmlServer(rawHtml, { stripStyles: true, maxLen: 900_000 }).trim();
}

function stripHtmlToPlainText(rawHtml: string): string {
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

function normalizeMessageId(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .replace(/^<+|>+$/g, '')
    .toLowerCase();
}

function deriveThreadId(subject: string, messageId: string, inReplyTo?: string, references?: string): string {
  const refs = String(references || '')
    .split(/\s+/)
    .map((s) => normalizeMessageId(s))
    .filter(Boolean);
  if (refs.length > 0) return refs[0];
  const reply = normalizeMessageId(inReplyTo);
  if (reply) return reply;
  const normSubj = String(subject || '')
    .replace(/^(re|fwd|fw)\s*:\s*/gi, '')
    .replace(/^(re|fwd|fw)\s*:\s*/gi, '')
    .trim()
    .toLowerCase();
  if (normSubj) {
    return `subj:${crypto.createHash('sha1').update(normSubj).digest('hex').slice(0, 16)}`;
  }
  return messageId || `msg:${crypto.randomUUID()}`;
}

function buildSnippet(textBody: string, htmlBody: string): string {
  const source =
    textBody ||
    String(htmlBody || '')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>');
  return String(source || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

function formatAddressList(addrObj: any): string {
  if (!addrObj) return '';
  if (typeof addrObj === 'string') return addrObj.trim();
  const list = Array.isArray(addrObj)
    ? addrObj
    : Array.isArray(addrObj.value)
      ? addrObj.value
      : [];
  return list
    .map((entry: any) => {
      const addr = String(entry?.address || '').trim();
      const name = String(entry?.name || '').trim();
      if (!addr) return name;
      return name && name.toLowerCase() !== addr.toLowerCase() ? `${name} <${addr}>` : addr;
    })
    .filter(Boolean)
    .join(', ');
}

function escapePbFilter(val: string): string {
  return String(val || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function redactMailAccount(acc: MailAccountRecord) {
  const { encrypted_password, ...safe } = acc;
  return {
    ...safe,
    has_password: Boolean(encrypted_password),
  };
}

// ============================================================================
// PocketBase Collection Bootstrap (Fail-Soft, Non-Blocking)
// ============================================================================

const MAIL_SUPER_ADMIN_RULE =
  "@request.auth.id != '' && (@request.auth.is_super_admin = true || @request.auth.role = 'super_admin')";

const MAIL_ACCOUNTS_FIELDS = [
  { name: 'owner_user_id', type: 'text', required: false },
  { name: 'owner_email', type: 'text', required: false },
  { name: 'display_name', type: 'text', required: false },
  { name: 'email_address', type: 'text', required: true },
  { name: 'imap_host', type: 'text', required: true },
  { name: 'imap_port', type: 'number', required: false },
  { name: 'imap_secure', type: 'bool', required: false },
  { name: 'smtp_host', type: 'text', required: true },
  { name: 'smtp_port', type: 'number', required: false },
  { name: 'smtp_secure', type: 'bool', required: false },
  { name: 'username', type: 'text', required: true },
  { name: 'encrypted_password', type: 'text', required: false },
  { name: 'sent_folder', type: 'text', required: false },
  { name: 'drafts_folder', type: 'text', required: false },
  { name: 'trash_folder', type: 'text', required: false },
  { name: 'archive_folder', type: 'text', required: false },
  { name: 'sync_window_days', type: 'number', required: false },
  { name: 'synced_from_date', type: 'text', required: false },
  { name: 'oldest_synced_date', type: 'text', required: false },
  { name: 'last_synced_at', type: 'text', required: false },
  { name: 'is_active', type: 'bool', required: false },
  { name: 'signature_html', type: 'text', required: false, max: 1500000 },
  { name: 'signature_text', type: 'text', required: false, max: 50000 },
  { name: 'signature_enabled_compose', type: 'bool', required: false },
  { name: 'signature_enabled_reply_forward', type: 'bool', required: false },
  { name: 'is_default_account', type: 'bool', required: false },
];

const EMAIL_MESSAGES_FIELDS = [
  { name: 'account_id', type: 'text', required: true },
  { name: 'owner_user_id', type: 'text', required: false },
  { name: 'folder', type: 'text', required: true },
  { name: 'remote_folder', type: 'text', required: false },
  { name: 'imap_uid', type: 'number', required: false },
  { name: 'message_id', type: 'text', required: false },
  { name: 'thread_id', type: 'text', required: false },
  { name: 'in_reply_to', type: 'text', required: false },
  { name: 'references', type: 'text', required: false },
  { name: 'from_name', type: 'text', required: false },
  { name: 'from_email', type: 'text', required: false },
  { name: 'to_addresses', type: 'text', required: false },
  { name: 'cc_addresses', type: 'text', required: false },
  { name: 'bcc_addresses', type: 'text', required: false },
  { name: 'subject', type: 'text', required: false },
  { name: 'snippet', type: 'text', required: false },
  { name: 'text_body', type: 'text', required: false, max: 500000 },
  { name: 'html_body', type: 'text', required: false, max: 1500000 },
  { name: 'date_sent', type: 'text', required: false },
  { name: 'is_read', type: 'bool', required: false },
  { name: 'is_starred', type: 'bool', required: false },
  { name: 'is_flagged', type: 'bool', required: false },
  { name: 'is_archived', type: 'bool', required: false },
  { name: 'is_trashed', type: 'bool', required: false },
  { name: 'snoozed_until', type: 'text', required: false },
  { name: 'scheduled_send_at', type: 'text', required: false },
  { name: 'schedule_status', type: 'text', required: false },
  { name: 'has_attachments', type: 'bool', required: false },
  { name: 'attachments_json', type: 'json', required: false },
  { name: 'linked_case_id', type: 'text', required: false },
  { name: 'linked_case_label', type: 'text', required: false },
  { name: 'linked_mortgage_id', type: 'text', required: false },
  { name: 'linked_mortgage_collection', type: 'text', required: false },
  { name: 'linked_mortgage_label', type: 'text', required: false },
];

async function ensureSinglePbCollection(
  pbRequest: MailRouterDeps['pbRequest'],
  suToken: string,
  name: string,
  fieldsDef: Array<{ name: string; type: string; required: boolean; max?: number }>,
  indexes: string[],
  timeoutMs = 5000
): Promise<{ ok: boolean; created?: boolean; addedFields: string[]; error?: string }> {
  try {
    const existingRes = await pbRequest<any>(`/api/collections/${encodeURIComponent(name)}`, {
      method: 'GET',
      token: suToken,
      timeoutMs,
    });

    const rules = {
      listRule: MAIL_SUPER_ADMIN_RULE,
      viewRule: MAIL_SUPER_ADMIN_RULE,
      createRule: MAIL_SUPER_ADMIN_RULE,
      updateRule: MAIL_SUPER_ADMIN_RULE,
      deleteRule: MAIL_SUPER_ADMIN_RULE,
    };

    if (!existingRes.ok && existingRes.status === 404) {
      const createRes = await pbRequest<any>('/api/collections', {
        method: 'POST',
        token: suToken,
        timeoutMs,
        body: {
          name,
          type: 'base',
          ...rules,
          fields: [
            ...fieldsDef,
            { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
            { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
          ],
          indexes,
        },
      });
      if (!createRes.ok) {
        return { ok: false, addedFields: [], error: createRes.error || `Failed to create ${name}.` };
      }
      return { ok: true, created: true, addedFields: fieldsDef.map((f) => f.name) };
    }

    if (!existingRes.ok || !existingRes.data) {
      return { ok: false, addedFields: [], error: existingRes.error || `Failed to inspect ${name}.` };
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
    let fieldLimitUpdated = false;
    for (const def of fieldsDef) {
      const existing = byName.get(def.name);
      if (!existing) {
        const nextField = usesV23Fields
          ? { ...def }
          : {
              name: def.name,
              type: def.type,
              required: Boolean(def.required),
              options: def.max ? { max: def.max } : {},
            };
        currentList.push(nextField);
        byName.set(def.name, nextField);
        addedFields.push(def.name);
      } else if (def.max && def.type === 'text') {
        if (usesV23Fields) {
          const curMax = Number(existing.max || 0);
          if (curMax < def.max) {
            existing.max = def.max;
            fieldLimitUpdated = true;
          }
        } else {
          const curMax = Number(existing?.options?.max || 0);
          if (curMax < def.max) {
            existing.options = { ...(existing.options || {}), max: def.max };
            fieldLimitUpdated = true;
          }
        }
      }
    }

    let rulesChanged = false;
    const patchBody: Record<string, any> = usesV23Fields
      ? { fields: currentList }
      : { schema: currentList };
    (Object.keys(rules) as Array<keyof typeof rules>).forEach((rk) => {
      if (String(col[rk] ?? '') !== String(rules[rk])) {
        patchBody[rk] = rules[rk];
        rulesChanged = true;
      }
    });

    if (addedFields.length === 0 && !rulesChanged && !fieldLimitUpdated) {
      return { ok: true, addedFields: [] };
    }

    const patchRes = await pbRequest<any>(`/api/collections/${encodeURIComponent(col.id || name)}`, {
      method: 'PATCH',
      token: suToken,
      body: patchBody,
      timeoutMs,
    });

    return {
      ok: patchRes.ok,
      addedFields: patchRes.ok ? addedFields : [],
      error: patchRes.ok ? undefined : patchRes.error,
    };
  } catch (err: any) {
    return { ok: false, addedFields: [], error: err?.message || `Failed to sync ${name} schema.` };
  }
}

export async function bootstrapMailCollections(
  pbRequest: MailRouterDeps['pbRequest'],
  suToken: string,
  options?: { timeoutMs?: number }
): Promise<{ ok: boolean; mailAccounts: any; emailMessages: any }> {
  const timeoutMs = options?.timeoutMs ?? 5000;
  try {
    const [mailAccounts, emailMessages] = await Promise.all([
      ensureSinglePbCollection(
        pbRequest,
        suToken,
        MAIL_ACCOUNTS_COLLECTION,
        MAIL_ACCOUNTS_FIELDS,
        [`CREATE INDEX idx_${MAIL_ACCOUNTS_COLLECTION}_email ON ${MAIL_ACCOUNTS_COLLECTION} (email_address)`],
        timeoutMs
      ),
      ensureSinglePbCollection(
        pbRequest,
        suToken,
        EMAIL_MESSAGES_COLLECTION,
        EMAIL_MESSAGES_FIELDS,
        [
          `CREATE INDEX idx_${EMAIL_MESSAGES_COLLECTION}_account_folder ON ${EMAIL_MESSAGES_COLLECTION} (account_id, folder)`,
          `CREATE INDEX idx_${EMAIL_MESSAGES_COLLECTION}_msg_id ON ${EMAIL_MESSAGES_COLLECTION} (message_id)`,
          `CREATE INDEX idx_${EMAIL_MESSAGES_COLLECTION}_date_sent ON ${EMAIL_MESSAGES_COLLECTION} (date_sent)`,
        ],
        timeoutMs
      ),
    ]);
    return { ok: mailAccounts.ok && emailMessages.ok, mailAccounts, emailMessages };
  } catch {
    return { ok: false, mailAccounts: null, emailMessages: null };
  }
}

// ============================================================================
// IMAP Helpers (cPanel Folder Detection, Safe Client Lifecycle, Sync/Backfill)
// ============================================================================

function createImapClient(account: MailAccountRecord, password: string): ImapFlow {
  return new ImapFlow({
    host: account.imap_host,
    port: validatePort(account.imap_port, account.imap_secure ? 993 : 143),
    secure: Boolean(account.imap_secure),
    auth: {
      user: account.username || account.email_address,
      pass: password,
    },
    logger: false,
    connectionTimeout: 12000,
    greetingTimeout: 10000,
    socketTimeout: 25000,
  });
}

async function detectImapSpecialFolders(client: ImapFlow, account: MailAccountRecord): Promise<{
  inbox: string;
  sent: string | null;
  drafts: string | null;
  trash: string | null;
  archive: string | null;
}> {
  let sent: string | null = account.sent_folder || null;
  let drafts: string | null = account.drafts_folder || null;
  let trash: string | null = account.trash_folder || null;
  let archive: string | null = account.archive_folder || null;

  try {
    const boxes = await client.list();
    for (const box of boxes) {
      const pathStr = String(box.path || '');
      const lower = pathStr.toLowerCase();
      const special = String(box.specialUse || '').toLowerCase();
      if (!sent && (special === '\\sent' || lower === 'sent' || lower === 'inbox.sent' || lower === 'sent items' || lower === 'sent messages')) {
        sent = pathStr;
      }
      if (!drafts && (special === '\\drafts' || lower === 'drafts' || lower === 'inbox.drafts')) {
        drafts = pathStr;
      }
      if (!trash && (special === '\\trash' || lower === 'trash' || lower === 'inbox.trash' || lower === 'deleted items')) {
        trash = pathStr;
      }
      if (!archive && (special === '\\archive' || lower === 'archive' || lower === 'inbox.archive')) {
        archive = pathStr;
      }
    }
  } catch {
    // Fall back to standard cPanel names
  }

  return {
    inbox: 'INBOX',
    sent: sent || 'INBOX.Sent',
    drafts: drafts || 'INBOX.Drafts',
    trash: trash || 'INBOX.Trash',
    archive: archive || 'INBOX.Archive',
  };
}

function createSmtpTransport(account: MailAccountRecord, password: string) {
  const port = validatePort(account.smtp_port, account.smtp_secure ? 465 : 587);
  return nodemailer.createTransport({
    host: account.smtp_host,
    port,
    secure: port === 465 ? true : Boolean(account.smtp_secure),
    auth: {
      user: account.username || account.email_address,
      pass: password,
    },
    connectionTimeout: 12000,
    greetingTimeout: 10000,
    socketTimeout: 25000,
  });
}

// ============================================================================
// Router Factory
// ============================================================================

export function createMailRouter(deps: MailRouterDeps): Router {
  const router = express.Router();

  // ---- Storage Abstraction (PocketBase authoritative, fail-soft JSON fallback) ----
  async function getStorageToken(callerToken?: string): Promise<string> {
    const su = await deps.getPbSuperuserToken({ timeoutMs: 5000 });
    return su || callerToken || '';
  }

  function readLocalMailStore(): {
    mail_accounts: MailAccountRecord[];
    email_messages: EmailMessageRecord[];
  } {
    const db = deps.readDatabase();
    return {
      mail_accounts: Array.isArray(db?.mail_accounts) ? db.mail_accounts : [],
      email_messages: Array.isArray(db?.email_messages) ? db.email_messages : [],
    };
  }

  function writeLocalMailStore(patch: {
    mail_accounts?: MailAccountRecord[];
    email_messages?: EmailMessageRecord[];
  }) {
    const db = deps.readDatabase();
    deps.writeDatabase({
      ...db,
      ...(patch.mail_accounts !== undefined ? { mail_accounts: patch.mail_accounts } : {}),
      ...(patch.email_messages !== undefined ? { email_messages: patch.email_messages } : {}),
    });
  }

  function normalizeAccount(raw: any): MailAccountRecord {
    return {
      id: String(raw?.id || ''),
      owner_user_id: String(raw?.owner_user_id || ''),
      owner_email: String(raw?.owner_email || ''),
      display_name: String(raw?.display_name || raw?.email_address || '').trim(),
      email_address: String(raw?.email_address || '').trim().toLowerCase(),
      imap_host: String(raw?.imap_host || '').trim().toLowerCase(),
      imap_port: validatePort(raw?.imap_port, 993),
      imap_secure: raw?.imap_secure !== false,
      smtp_host: String(raw?.smtp_host || '').trim().toLowerCase(),
      smtp_port: validatePort(raw?.smtp_port, 465),
      smtp_secure: raw?.smtp_secure !== false,
      username: String(raw?.username || raw?.email_address || '').trim(),
      encrypted_password: String(raw?.encrypted_password || ''),
      sent_folder: String(raw?.sent_folder || '').trim() || undefined,
      drafts_folder: String(raw?.drafts_folder || '').trim() || undefined,
      trash_folder: String(raw?.trash_folder || '').trim() || undefined,
      archive_folder: String(raw?.archive_folder || '').trim() || undefined,
      sync_window_days: Number(raw?.sync_window_days) || DEFAULT_SYNC_WINDOW_DAYS,
      synced_from_date: String(raw?.synced_from_date || '').trim() || undefined,
      oldest_synced_date: String(raw?.oldest_synced_date || '').trim() || undefined,
      last_synced_at: String(raw?.last_synced_at || '').trim() || undefined,
      is_active: raw?.is_active !== false,
      signature_html: sanitizeSignatureHtmlServer(String(raw?.signature_html || '')),
      signature_text: String(raw?.signature_text || '').slice(0, 12000),
      signature_enabled_compose:
        typeof raw?.signature_enabled_compose === 'boolean' ? raw.signature_enabled_compose : true,
      signature_enabled_reply_forward:
        typeof raw?.signature_enabled_reply_forward === 'boolean'
          ? raw.signature_enabled_reply_forward
          : true,
      is_default_account: Boolean(raw?.is_default_account),
      created: String(raw?.created || ''),
      updated: String(raw?.updated || ''),
    };
  }

  function normalizeMessage(raw: any): EmailMessageRecord {
    let attachments: MailAttachmentMeta[] = [];
    if (Array.isArray(raw?.attachments_json)) {
      attachments = raw.attachments_json;
    } else if (typeof raw?.attachments_json === 'string' && raw.attachments_json.trim()) {
      try {
        const parsed = JSON.parse(raw.attachments_json);
        if (Array.isArray(parsed)) attachments = parsed;
      } catch {
        attachments = [];
      }
    }
    const folderRaw = String(raw?.folder || 'inbox').trim().toLowerCase();
    const folder: EmailMessageRecord['folder'] =
      folderRaw === 'sent' ||
      folderRaw === 'drafts' ||
      folderRaw === 'scheduled' ||
      folderRaw === 'archive' ||
      folderRaw === 'trash'
        ? folderRaw
        : 'inbox';

    const scheduleStatusRaw = String(raw?.schedule_status || '').trim().toLowerCase();
    const scheduleStatus: EmailMessageRecord['schedule_status'] =
      scheduleStatusRaw === 'scheduled' ||
      scheduleStatusRaw === 'sent' ||
      scheduleStatusRaw === 'cancelled' ||
      scheduleStatusRaw === 'failed'
        ? scheduleStatusRaw
        : '';

    return {
      id: String(raw?.id || ''),
      account_id: String(raw?.account_id || ''),
      owner_user_id: String(raw?.owner_user_id || ''),
      folder,
      remote_folder: String(raw?.remote_folder || '').trim() || undefined,
      imap_uid: Number.isFinite(Number(raw?.imap_uid)) && Number(raw?.imap_uid) > 0 ? Number(raw.imap_uid) : undefined,
      message_id: String(raw?.message_id || ''),
      thread_id: String(raw?.thread_id || raw?.message_id || raw?.id || ''),
      in_reply_to: String(raw?.in_reply_to || '').trim() || undefined,
      references: String(raw?.references || '').trim() || undefined,
      from_name: String(raw?.from_name || '').trim(),
      from_email: String(raw?.from_email || '').trim().toLowerCase(),
      to_addresses: String(raw?.to_addresses || '').trim(),
      cc_addresses: String(raw?.cc_addresses || '').trim() || undefined,
      bcc_addresses: String(raw?.bcc_addresses || '').trim() || undefined,
      subject: String(raw?.subject || '(No Subject)'),
      snippet: String(raw?.snippet || ''),
      text_body: String(raw?.text_body || ''),
      html_body: String(raw?.html_body || ''),
      date_sent: String(raw?.date_sent || raw?.created || new Date().toISOString()),
      is_read: Boolean(raw?.is_read),
      is_starred: Boolean(raw?.is_starred),
      is_flagged: Boolean(raw?.is_flagged),
      is_archived: Boolean(raw?.is_archived || folder === 'archive'),
      is_trashed: Boolean(raw?.is_trashed || folder === 'trash'),
      snoozed_until: String(raw?.snoozed_until || '').trim() || undefined,
      scheduled_send_at: String(raw?.scheduled_send_at || '').trim() || undefined,
      schedule_status: scheduleStatus,
      has_attachments: Boolean(raw?.has_attachments || attachments.length > 0),
      attachments_json: attachments,
      linked_case_id: String(raw?.linked_case_id || '').trim() || undefined,
      linked_case_label: String(raw?.linked_case_label || '').trim() || undefined,
      linked_mortgage_id: String(raw?.linked_mortgage_id || '').trim() || undefined,
      linked_mortgage_collection: (String(raw?.linked_mortgage_collection || '').trim() as any) || '',
      linked_mortgage_label: String(raw?.linked_mortgage_label || '').trim() || undefined,
      created: String(raw?.created || ''),
      updated: String(raw?.updated || ''),
    };
  }

  async function listAllAccounts(token: string): Promise<{ items: MailAccountRecord[]; fromPb: boolean }> {
    const pbRes = await deps.pbListCollectionWithMeta<any>(MAIL_ACCOUNTS_COLLECTION, token, {
      sort: '-updated',
      perPage: '100',
    });
    if (pbRes.ok) {
      const normalized = pbRes.items.map(normalizeAccount);
      writeLocalMailStore({ mail_accounts: normalized });
      return { items: normalized, fromPb: true };
    }
    const local = readLocalMailStore().mail_accounts.map(normalizeAccount);
    return { items: local, fromPb: false };
  }

  async function saveAccountRecord(
    token: string,
    payload: Omit<MailAccountRecord, 'id'> & { id?: string }
  ): Promise<MailAccountRecord> {
    const isUpdate = Boolean(payload.id && !payload.id.startsWith('mailacc_'));
    const body = { ...payload };
    delete (body as any).id;

    let saved: MailAccountRecord | null = null;
    if (isUpdate && payload.id) {
      const res = await deps.pbRequest<any>(
        `/api/collections/${MAIL_ACCOUNTS_COLLECTION}/records/${encodeURIComponent(payload.id)}`,
        { method: 'PATCH', token, body }
      );
      if (res.ok && res.data?.id) saved = normalizeAccount(res.data);
    } else {
      const res = await deps.pbRequest<any>(
        `/api/collections/${MAIL_ACCOUNTS_COLLECTION}/records`,
        { method: 'POST', token, body }
      );
      if (res.ok && res.data?.id) saved = normalizeAccount(res.data);
    }

    const local = readLocalMailStore();
    if (!saved) {
      saved = normalizeAccount({
        ...payload,
        id: payload.id || `mailacc_${crypto.randomUUID().slice(0, 12)}`,
        created: payload.created || new Date().toISOString(),
        updated: new Date().toISOString(),
      });
    }
    const nextList = [
      saved,
      ...local.mail_accounts.filter((a) => a.id !== saved!.id),
    ];
    writeLocalMailStore({ mail_accounts: nextList });
    return saved;
  }

  async function deleteAccountRecord(token: string, accountId: string): Promise<void> {
    if (!accountId.startsWith('mailacc_')) {
      await deps.pbRequest(
        `/api/collections/${MAIL_ACCOUNTS_COLLECTION}/records/${encodeURIComponent(accountId)}`,
        { method: 'DELETE', token }
      );
    }
    const local = readLocalMailStore();
    writeLocalMailStore({
      mail_accounts: local.mail_accounts.filter((a) => a.id !== accountId),
      email_messages: local.email_messages.filter((m) => m.account_id !== accountId),
    });
  }

  async function listMessagesForAccount(
    token: string,
    accountId?: string
  ): Promise<{ items: EmailMessageRecord[]; fromPb: boolean }> {
    const query: Record<string, string> = {
      sort: '-date_sent',
      perPage: '500',
    };
    if (accountId) {
      query.filter = `account_id="${escapePbFilter(accountId)}"`;
    }
    const pbRes = await deps.pbListCollectionWithMeta<any>(EMAIL_MESSAGES_COLLECTION, token, query);
    if (pbRes.ok) {
      const normalized = pbRes.items.map(normalizeMessage);
      if (!accountId) {
        writeLocalMailStore({ email_messages: normalized });
      } else {
        const local = readLocalMailStore();
        const others = local.email_messages.filter((m) => m.account_id !== accountId);
        writeLocalMailStore({ email_messages: [...normalized, ...others] });
      }
      return { items: normalized, fromPb: true };
    }
    const local = readLocalMailStore().email_messages.map(normalizeMessage);
    return {
      items: accountId ? local.filter((m) => m.account_id === accountId) : local,
      fromPb: false,
    };
  }

  async function createMessageRecord(
    token: string,
    record: Omit<EmailMessageRecord, 'id'>
  ): Promise<EmailMessageRecord> {
    const res = await deps.pbRequest<any>(
      `/api/collections/${EMAIL_MESSAGES_COLLECTION}/records`,
      { method: 'POST', token, body: record }
    );
    const saved =
      res.ok && res.data?.id
        ? normalizeMessage(res.data)
        : normalizeMessage({
            ...record,
            id: `mailmsg_${crypto.randomUUID().slice(0, 12)}`,
            created: new Date().toISOString(),
            updated: new Date().toISOString(),
          });
    const local = readLocalMailStore();
    writeLocalMailStore({
      email_messages: [saved, ...local.email_messages.filter((m) => m.id !== saved.id)],
    });
    return saved;
  }

  async function updateMessageRecord(
    token: string,
    id: string,
    patch: Partial<EmailMessageRecord>
  ): Promise<EmailMessageRecord | null> {
    let saved: EmailMessageRecord | null = null;
    if (!id.startsWith('mailmsg_')) {
      const res = await deps.pbRequest<any>(
        `/api/collections/${EMAIL_MESSAGES_COLLECTION}/records/${encodeURIComponent(id)}`,
        { method: 'PATCH', token, body: patch }
      );
      if (res.ok && res.data?.id) saved = normalizeMessage(res.data);
    }
    const local = readLocalMailStore();
    const existing = local.email_messages.find((m) => m.id === id);
    if (!saved && existing) {
      saved = normalizeMessage({ ...existing, ...patch, updated: new Date().toISOString() });
    }
    if (saved) {
      writeLocalMailStore({
        email_messages: local.email_messages.map((m) => (m.id === id ? saved! : m)),
      });
    }
    return saved;
  }

  async function deleteMessageRecord(token: string, id: string): Promise<void> {
    if (!id.startsWith('mailmsg_')) {
      await deps.pbRequest(
        `/api/collections/${EMAIL_MESSAGES_COLLECTION}/records/${encodeURIComponent(id)}`,
        { method: 'DELETE', token }
      );
    }
    const local = readLocalMailStore();
    writeLocalMailStore({
      email_messages: local.email_messages.filter((m) => m.id !== id),
    });
  }

  async function getMessageById(token: string, id: string): Promise<EmailMessageRecord | null> {
    if (!id.startsWith('mailmsg_')) {
      const res = await deps.pbRequest<any>(
        `/api/collections/${EMAIL_MESSAGES_COLLECTION}/records/${encodeURIComponent(id)}`,
        { method: 'GET', token }
      );
      if (res.ok && res.data?.id) return normalizeMessage(res.data);
    }
    const local = readLocalMailStore();
    const found = local.email_messages.find((m) => m.id === id);
    return found ? normalizeMessage(found) : null;
  }

  // ---- Strict Super Admin Auth Middleware for EVERY /api/mail/* Route ----
  router.use(async (req: Request, res: Response, next) => {
    const auth = await deps.verifyStrictSuperAdmin(req);
    if (!auth.ok || !auth.user) {
      return res.status(auth.status || 403).json({
        success: false,
        error: auth.error || 'Strict Super Admin authorization required to access Firm Mail.',
      });
    }
    (req as any).mailAdmin = auth.user;
    (req as any).mailCallerToken = auth.token || '';
    return next();
  });

  // ---- Helper: Sync a single IMAP mailbox within a date range ----
  async function syncImapMailboxRange(params: {
    client: ImapFlow;
    storageToken: string;
    account: MailAccountRecord;
    ownerUserId: string;
    remoteFolder: string;
    localFolder: EmailMessageRecord['folder'];
    sinceDate: Date;
    beforeDate?: Date;
    maxCount: number;
    existingUidKeys: Set<string>;
    existingMsgIds: Set<string>;
  }): Promise<{ fetched: number; skipped: number; earliestDate?: string }> {
    const {
      client,
      storageToken,
      account,
      ownerUserId,
      remoteFolder,
      localFolder,
      sinceDate,
      beforeDate,
      maxCount,
      existingUidKeys,
      existingMsgIds,
    } = params;

    let fetched = 0;
    let skipped = 0;
    let earliestMs = Number.POSITIVE_INFINITY;

    let lock: any = null;
    try {
      lock = await client.getMailboxLock(remoteFolder);
      const searchCriteria: Record<string, any> = { since: sinceDate };
      if (beforeDate) {
        searchCriteria.before = beforeDate;
      }

      const uidsRaw = await client.search(searchCriteria, { uid: true });
      const uids = Array.isArray(uidsRaw) ? uidsRaw : [];
      if (uids.length === 0) {
        return { fetched: 0, skipped: 0 };
      }

      // Fetch newest UIDs first within this window so recent correspondence lands immediately
      const targetUids = [...uids]
        .sort((a, b) => b - a)
        .filter((uid) => {
          const key = `${account.id}:${localFolder}:${uid}`;
          if (existingUidKeys.has(key)) {
            skipped += 1;
            return false;
          }
          return true;
        })
        .slice(0, maxCount);

      if (targetUids.length === 0) {
        return { fetched: 0, skipped };
      }

      const range = targetUids.join(',');
      for await (const msg of client.fetch(
        range,
        {
          uid: true,
          flags: true,
          envelope: true,
          internalDate: true,
          source: true,
        },
        { uid: true }
      )) {
        try {
          const uid = Number(msg.uid || 0);
          const uidKey = `${account.id}:${localFolder}:${uid}`;
          if (uid > 0 && existingUidKeys.has(uidKey)) {
            skipped += 1;
            continue;
          }

          const parsed = msg.source ? await simpleParser(msg.source) : null;
          const rawMsgId = normalizeMessageId(parsed?.messageId || msg.envelope?.messageId || '');
          const effectiveMsgId = rawMsgId || `imap:${account.id}:${localFolder}:${uid}`;

          if (rawMsgId && existingMsgIds.has(`${account.id}:${localFolder}:${rawMsgId}`)) {
            if (uid > 0) existingUidKeys.add(uidKey);
            skipped += 1;
            continue;
          }

          const fromFirst = parsed?.from?.value?.[0] || msg.envelope?.from?.[0];
          const fromEmail = String(fromFirst?.address || '').trim().toLowerCase();
          const fromName = String(fromFirst?.name || fromEmail || 'Unknown Sender').trim();
          const toStr = formatAddressList(parsed?.to || msg.envelope?.to);
          const ccStr = formatAddressList(parsed?.cc || msg.envelope?.cc);
          const subject = String(parsed?.subject || msg.envelope?.subject || '(No Subject)').trim();
          const textBody = String(parsed?.text || '').slice(0, 200000);
          const attachments: MailAttachmentMeta[] = Array.isArray(parsed?.attachments)
            ? parsed.attachments.slice(0, 20).map((att, idx) => {
                const buf = Buffer.isBuffer(att.content) ? att.content : null;
                const size = Number(att.size || buf?.length || 0);
                return {
                  index: idx,
                  filename: sanitizeFilename(att.filename || `attachment-${idx + 1}`),
                  contentType: String(att.contentType || 'application/octet-stream'),
                  size,
                  cid: att.cid ? String(att.cid) : undefined,
                  ...(buf && size > 0 && size <= MAX_STORED_INLINE_ATTACHMENT_BYTES
                    ? { contentBase64: buf.toString('base64') }
                    : {}),
                };
              })
            : [];

          // Resolve safe raster CID inline images (e.g., e-signature logos) into data URIs for reader display
          let rawHtmlBody = typeof parsed?.html === 'string' ? parsed.html : '';
          if (rawHtmlBody && attachments.length > 0) {
            for (const att of attachments) {
              if (!att.cid || !att.contentBase64) continue;
              const mime = String(att.contentType || '').toLowerCase();
              if (!/^image\/(png|jpeg|jpg|webp|gif)$/.test(mime)) continue;
              const normalizedMime = mime === 'image/jpg' ? 'image/jpeg' : mime;
              const cleanCid = att.cid.replace(/^<+|>+$/g, '').trim();
              if (!cleanCid) continue;
              const escapedCid = cleanCid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              rawHtmlBody = rawHtmlBody.replace(
                new RegExp(`cid:${escapedCid}`, 'gi'),
                `data:${normalizedMime};base64,${att.contentBase64}`
              );
            }
          }

          const htmlBody = sanitizeEmailHtmlServer(rawHtmlBody);
          const snippet = buildSnippet(textBody, htmlBody);

          const dateVal = parsed?.date || (msg.internalDate instanceof Date ? msg.internalDate : new Date());
          const dateIso = !Number.isNaN(dateVal.getTime()) ? dateVal.toISOString() : new Date().toISOString();
          const dateMs = Date.parse(dateIso);
          if (Number.isFinite(dateMs) && dateMs < earliestMs) {
            earliestMs = dateMs;
          }

          const referencesList = Array.isArray(parsed?.references)
            ? parsed.references.join(' ')
            : String(parsed?.references || '');
          const inReplyTo = String(parsed?.inReplyTo || '');
          const threadId = deriveThreadId(subject, effectiveMsgId, inReplyTo, referencesList);

          const flags = msg.flags instanceof Set ? msg.flags : new Set<string>();
          const isRead = localFolder === 'sent' || localFolder === 'drafts' || flags.has('\\Seen');
          const isStarred = flags.has('\\Flagged');

          await createMessageRecord(storageToken, {
            account_id: account.id,
            owner_user_id: ownerUserId,
            folder: localFolder,
            remote_folder: remoteFolder,
            imap_uid: uid > 0 ? uid : undefined,
            message_id: effectiveMsgId,
            thread_id: threadId,
            in_reply_to: normalizeMessageId(inReplyTo) || undefined,
            references: referencesList.slice(0, 1000) || undefined,
            from_name: fromName,
            from_email: fromEmail,
            to_addresses: toStr,
            cc_addresses: ccStr || undefined,
            subject,
            snippet,
            text_body: textBody,
            html_body: htmlBody,
            date_sent: dateIso,
            is_read: isRead,
            is_starred: isStarred,
            is_archived: localFolder === 'archive',
            is_trashed: localFolder === 'trash',
            has_attachments: attachments.length > 0,
            attachments_json: attachments,
          });

          if (uid > 0) existingUidKeys.add(uidKey);
          if (rawMsgId) existingMsgIds.add(`${account.id}:${localFolder}:${rawMsgId}`);
          fetched += 1;
        } catch {
          // Skip malformed MIME messages without aborting mailbox sync
        }
      }
    } catch {
      // Mailbox may not exist on this cPanel account (e.g., Archive/Drafts)
    } finally {
      if (lock) {
        try {
          lock.release();
        } catch {
          // ignore release error
        }
      }
    }

    return {
      fetched,
      skipped,
      earliestDate: Number.isFinite(earliestMs) ? new Date(earliestMs).toISOString() : undefined,
    };
  }

  // ============================================================================
  // ROUTES
  // ============================================================================

  // 1. GET /api/mail/accounts
  router.get('/accounts', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const suToken = await deps.getPbSuperuserToken({ timeoutMs: 4000 });
      if (suToken) {
        await bootstrapMailCollections(deps.pbRequest, suToken, { timeoutMs: 4000 }).catch(() => null);
      }
      const { items } = await listAllAccounts(storageToken);
      return res.json({
        success: true,
        accounts: items.map(redactMailAccount),
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to load mail accounts.' });
    }
  });

  // 2. POST /api/mail/accounts (create or update cPanel IMAP/SMTP account)
  router.post('/accounts', async (req: Request, res: Response) => {
    try {
      const admin = (req as any).mailAdmin as { id: string; email: string; name: string };
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const suToken = await deps.getPbSuperuserToken({ timeoutMs: 4000 });
      if (suToken) {
        await bootstrapMailCollections(deps.pbRequest, suToken, { timeoutMs: 4000 }).catch(() => null);
      }

      const body = req.body || {};
      const emailAddress = String(body.email_address || body.email || '').trim().toLowerCase();
      if (!emailAddress || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddress)) {
        return res.status(400).json({ success: false, error: 'A valid cPanel email address is required.' });
      }

      const imapCheck = validateMailHost(body.imap_host, 'IMAP');
      if (!imapCheck.ok) {
        return res.status(400).json({ success: false, error: imapCheck.error });
      }
      const smtpCheck = validateMailHost(body.smtp_host || body.imap_host, 'SMTP');
      if (!smtpCheck.ok) {
        return res.status(400).json({ success: false, error: smtpCheck.error });
      }

      const existingAccounts = (await listAllAccounts(storageToken)).items;
      const existingById = body.id
        ? existingAccounts.find((a) => a.id === String(body.id).trim())
        : existingAccounts.find((a) => a.email_address === emailAddress);

      const rawPassword = typeof body.password === 'string' ? body.password : '';
      let encryptedPassword = existingById?.encrypted_password || '';
      if (rawPassword) {
        encryptedPassword = encryptMailSecret(rawPassword);
      }
      if (!encryptedPassword) {
        return res.status(400).json({
          success: false,
          error: 'cPanel mailbox password is required when connecting a new email account.',
        });
      }

      const saved = await saveAccountRecord(storageToken, {
        id: existingById?.id,
        owner_user_id: admin.id,
        owner_email: admin.email,
        display_name: String(body.display_name || admin.name || emailAddress).trim().slice(0, 120),
        email_address: emailAddress,
        imap_host: imapCheck.host,
        imap_port: validatePort(body.imap_port, 993),
        imap_secure: body.imap_secure !== false,
        smtp_host: smtpCheck.host,
        smtp_port: validatePort(body.smtp_port, 465),
        smtp_secure: body.smtp_secure !== false,
        username: String(body.username || emailAddress).trim(),
        encrypted_password: encryptedPassword,
        sent_folder: String(body.sent_folder || existingById?.sent_folder || '').trim() || undefined,
        drafts_folder: String(body.drafts_folder || existingById?.drafts_folder || '').trim() || undefined,
        trash_folder: String(body.trash_folder || existingById?.trash_folder || '').trim() || undefined,
        archive_folder: String(body.archive_folder || existingById?.archive_folder || '').trim() || undefined,
        sync_window_days: Math.min(365, Math.max(7, Number(body.sync_window_days) || DEFAULT_SYNC_WINDOW_DAYS)),
        synced_from_date: existingById?.synced_from_date,
        oldest_synced_date: existingById?.oldest_synced_date,
        last_synced_at: existingById?.last_synced_at,
        is_active: true,
        signature_html:
          body.signature_html !== undefined
            ? sanitizeSignatureHtmlServer(String(body.signature_html || ''))
            : existingById?.signature_html || '',
        signature_text:
          body.signature_text !== undefined
            ? String(body.signature_text || '').slice(0, 12000)
            : existingById?.signature_text || '',
        signature_enabled_compose:
          typeof body.signature_enabled_compose === 'boolean'
            ? body.signature_enabled_compose
            : existingById?.signature_enabled_compose ?? true,
        signature_enabled_reply_forward:
          typeof body.signature_enabled_reply_forward === 'boolean'
            ? body.signature_enabled_reply_forward
            : existingById?.signature_enabled_reply_forward ?? true,
        is_default_account:
          typeof body.is_default_account === 'boolean'
            ? body.is_default_account
            : existingById?.is_default_account ?? existingAccounts.length === 0,
      });

      return res.json({
        success: true,
        account: redactMailAccount(saved),
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to save mail account.' });
    }
  });

  // 2b. GET /api/mail/settings (Per-account e-signature & preferences, redacted — never exposes passwords)
  router.get('/settings', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const suToken = await deps.getPbSuperuserToken({ timeoutMs: 4000 });
      if (suToken) {
        await bootstrapMailCollections(deps.pbRequest, suToken, { timeoutMs: 4000 }).catch(() => null);
      }
      const { items } = await listAllAccounts(storageToken);
      const requestedAccountId = String(req.query.accountId || '').trim();
      const defaultAccount =
        items.find((a) => a.is_default_account) || items[0] || null;
      const activeAccount =
        (requestedAccountId ? items.find((a) => a.id === requestedAccountId) : null) ||
        defaultAccount;

      return res.json({
        success: true,
        defaultAccountId: defaultAccount?.id || '',
        activeAccountId: activeAccount?.id || '',
        accounts: items.map(redactMailAccount),
        settings: activeAccount
          ? {
              accountId: activeAccount.id,
              email_address: activeAccount.email_address,
              display_name: activeAccount.display_name,
              signature_html: activeAccount.signature_html || '',
              signature_text: activeAccount.signature_text || '',
              signature_enabled_compose: activeAccount.signature_enabled_compose !== false,
              signature_enabled_reply_forward: activeAccount.signature_enabled_reply_forward !== false,
              is_default_account: Boolean(activeAccount.is_default_account),
            }
          : null,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to load mail settings.' });
    }
  });

  // 2c. PUT/PATCH /api/mail/settings (Persist e-signature & preferences on mail_accounts without touching passwords)
  const handleSaveMailSettings = async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const suToken = await deps.getPbSuperuserToken({ timeoutMs: 4000 });
      if (suToken) {
        await bootstrapMailCollections(deps.pbRequest, suToken, { timeoutMs: 4000 }).catch(() => null);
      }

      const body = req.body || {};
      const { items: accounts } = await listAllAccounts(storageToken);
      const accountId = String(body.accountId || body.id || '').trim();
      const target = accountId
        ? accounts.find((a) => a.id === accountId)
        : accounts.find((a) => a.is_default_account) || accounts[0];

      if (!target) {
        return res.status(404).json({
          success: false,
          error: 'Connect a cPanel email account first before saving e-signature settings.',
        });
      }

      const cleanSigHtml =
        body.signature_html !== undefined
          ? sanitizeSignatureHtmlServer(String(body.signature_html || ''))
          : target.signature_html || '';
      const cleanSigText =
        body.signature_text !== undefined && String(body.signature_text || '').trim()
          ? String(body.signature_text || '').slice(0, 12000)
          : stripHtmlToPlainText(cleanSigHtml).slice(0, 12000);

      const markAsDefault =
        typeof body.is_default_account === 'boolean'
          ? body.is_default_account
          : Boolean(target.is_default_account);

      if (markAsDefault) {
        for (const other of accounts) {
          if (other.id !== target.id && other.is_default_account) {
            await saveAccountRecord(storageToken, {
              ...other,
              is_default_account: false,
            }).catch(() => null);
          }
        }
      }

      const updated = await saveAccountRecord(storageToken, {
        ...target,
        display_name:
          typeof body.display_name === 'string' && body.display_name.trim()
            ? body.display_name.trim().slice(0, 120)
            : target.display_name,
        signature_html: cleanSigHtml,
        signature_text: cleanSigText,
        signature_enabled_compose:
          typeof body.signature_enabled_compose === 'boolean'
            ? body.signature_enabled_compose
            : target.signature_enabled_compose !== false,
        signature_enabled_reply_forward:
          typeof body.signature_enabled_reply_forward === 'boolean'
            ? body.signature_enabled_reply_forward
            : target.signature_enabled_reply_forward !== false,
        is_default_account: markAsDefault,
      });

      const refreshed = (await listAllAccounts(storageToken)).items;
      return res.json({
        success: true,
        account: redactMailAccount(updated),
        accounts: refreshed.map(redactMailAccount),
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to save mail settings.' });
    }
  };
  router.put('/settings', handleSaveMailSettings);
  router.patch('/settings', handleSaveMailSettings);

  // 3. POST /api/mail/accounts/:id/test (verify live IMAP + SMTP)
  router.post('/accounts/:id/test', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const { items } = await listAllAccounts(storageToken);
      const account = items.find((a) => a.id === String(req.params.id || '').trim());
      if (!account) {
        return res.status(404).json({ success: false, error: 'Mail account not found.' });
      }

      const password = decryptMailSecret(account.encrypted_password);
      if (!password) {
        return res.status(400).json({
          success: false,
          error: 'Stored mailbox password could not be decrypted. Please re-enter the cPanel password and save.',
        });
      }

      const imapCheck = validateMailHost(account.imap_host, 'IMAP');
      const smtpCheck = validateMailHost(account.smtp_host, 'SMTP');
      if (!imapCheck.ok || !smtpCheck.ok) {
        return res.status(400).json({ success: false, error: imapCheck.error || smtpCheck.error });
      }

      let imapOk = false;
      let imapError = '';
      let detectedFolders: any = null;
      const client = createImapClient(account, password);
      try {
        await client.connect();
        detectedFolders = await detectImapSpecialFolders(client, account);
        imapOk = true;
      } catch (err: any) {
        imapError = err?.responseText || err?.message || 'IMAP connection failed.';
      } finally {
        await client.logout().catch(() => null);
      }

      let smtpOk = false;
      let smtpError = '';
      const transport = createSmtpTransport(account, password);
      try {
        await transport.verify();
        smtpOk = true;
      } catch (err: any) {
        smtpError = err?.response || err?.message || 'SMTP verification failed.';
      } finally {
        transport.close();
      }

      if (imapOk && detectedFolders) {
        await saveAccountRecord(storageToken, {
          ...account,
          sent_folder: detectedFolders.sent || account.sent_folder,
          drafts_folder: detectedFolders.drafts || account.drafts_folder,
          trash_folder: detectedFolders.trash || account.trash_folder,
          archive_folder: detectedFolders.archive || account.archive_folder,
        });
      }

      return res.json({
        success: imapOk && smtpOk,
        imap: { ok: imapOk, error: imapError || undefined },
        smtp: { ok: smtpOk, error: smtpError || undefined },
        detectedFolders,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Connection test failed.' });
    }
  });

  // 4. DELETE /api/mail/accounts/:id
  router.delete('/accounts/:id', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const id = String(req.params.id || '').trim();
      if (!id) return res.status(400).json({ success: false, error: 'Account ID is required.' });
      await deleteAccountRecord(storageToken, id);
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to delete mail account.' });
    }
  });

  // 5. POST /api/mail/sync (90-day initial sync or incremental Sync Now with UID/Message-ID dedupe)
  router.post('/sync', async (req: Request, res: Response) => {
    try {
      const admin = (req as any).mailAdmin as { id: string; email: string; name: string };
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const { items: accounts } = await listAllAccounts(storageToken);
      const requestedAccountId = String(req.body?.accountId || '').trim();
      const account = requestedAccountId
        ? accounts.find((a) => a.id === requestedAccountId)
        : accounts[0];

      if (!account) {
        return res.status(404).json({
          success: false,
          error: 'No cPanel mail account configured yet. Open Mail Settings to connect your mailbox.',
        });
      }

      const password = decryptMailSecret(account.encrypted_password);
      if (!password) {
        return res.status(400).json({
          success: false,
          error: 'Mailbox password needs to be re-saved in Mail Settings before syncing.',
        });
      }

      const imapCheck = validateMailHost(account.imap_host, 'IMAP');
      if (!imapCheck.ok) {
        return res.status(400).json({ success: false, error: imapCheck.error });
      }

      const { items: existingMessages } = await listMessagesForAccount(storageToken, account.id);
      const existingUidKeys = new Set<string>();
      const existingMsgIds = new Set<string>();
      existingMessages.forEach((m) => {
        if (m.imap_uid) existingUidKeys.add(`${account.id}:${m.folder}:${m.imap_uid}`);
        const mid = normalizeMessageId(m.message_id);
        if (mid) existingMsgIds.add(`${account.id}:${m.folder}:${mid}`);
      });

      const windowDays = Math.min(365, Math.max(7, Number(account.sync_window_days) || DEFAULT_SYNC_WINDOW_DAYS));
      const now = new Date();
      const initialSince = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);

      // Incremental sync looks back 3 days from last_synced_at (or full 90-day initial window)
      const isInitialSync = !account.last_synced_at || !account.oldest_synced_date;
      const sinceDate = isInitialSync
        ? initialSince
        : new Date(Math.max(initialSince.getTime(), Date.parse(account.last_synced_at!) - 3 * 24 * 60 * 60 * 1000));

      const client = createImapClient(account, password);
      let totalFetched = 0;
      let totalSkipped = 0;
      let detectedFolders: Awaited<ReturnType<typeof detectImapSpecialFolders>> | null = null;

      try {
        await client.connect();
        detectedFolders = await detectImapSpecialFolders(client, account);

        const foldersToSync: Array<{ remote: string; local: EmailMessageRecord['folder'] }> = [
          { remote: detectedFolders.inbox, local: 'inbox' },
        ];
        if (detectedFolders.sent) foldersToSync.push({ remote: detectedFolders.sent, local: 'sent' });
        if (detectedFolders.drafts) foldersToSync.push({ remote: detectedFolders.drafts, local: 'drafts' });

        for (const target of foldersToSync) {
          const result = await syncImapMailboxRange({
            client,
            storageToken,
            account,
            ownerUserId: admin.id,
            remoteFolder: target.remote,
            localFolder: target.local,
            sinceDate,
            maxCount: MAX_MESSAGES_PER_SYNC_FOLDER,
            existingUidKeys,
            existingMsgIds,
          });
          totalFetched += result.fetched;
          totalSkipped += result.skipped;
        }
      } catch (err: any) {
        return res.status(502).json({
          success: false,
          error: `IMAP sync failed: ${err?.responseText || err?.message || 'Unable to connect to cPanel IMAP server.'}`,
        });
      } finally {
        await client.logout().catch(() => null);
      }

      const syncedFromIso = account.synced_from_date || initialSince.toISOString();
      const oldestSyncedIso = account.oldest_synced_date || initialSince.toISOString();

      const updatedAccount = await saveAccountRecord(storageToken, {
        ...account,
        sent_folder: detectedFolders?.sent || account.sent_folder,
        drafts_folder: detectedFolders?.drafts || account.drafts_folder,
        trash_folder: detectedFolders?.trash || account.trash_folder,
        archive_folder: detectedFolders?.archive || account.archive_folder,
        synced_from_date: syncedFromIso,
        oldest_synced_date: oldestSyncedIso,
        last_synced_at: now.toISOString(),
      });

      return res.json({
        success: true,
        fetchedCount: totalFetched,
        skippedDuplicates: totalSkipped,
        isInitialSync,
        syncedFromDate: syncedFromIso,
        oldestSyncedDate: oldestSyncedIso,
        lastSyncedAt: now.toISOString(),
        account: redactMailAccount(updatedAccount),
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Mail sync failed.' });
    }
  });

  // 6. POST /api/mail/backfill (Chunked "Load Older History" stepping back 90 days at a time)
  router.post('/backfill', async (req: Request, res: Response) => {
    try {
      const admin = (req as any).mailAdmin as { id: string; email: string; name: string };
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const { items: accounts } = await listAllAccounts(storageToken);
      const requestedAccountId = String(req.body?.accountId || '').trim();
      const account = requestedAccountId
        ? accounts.find((a) => a.id === requestedAccountId)
        : accounts[0];

      if (!account) {
        return res.status(404).json({ success: false, error: 'No cPanel mail account configured.' });
      }

      const password = decryptMailSecret(account.encrypted_password);
      if (!password) {
        return res.status(400).json({
          success: false,
          error: 'Mailbox password needs to be re-saved in Mail Settings before loading older history.',
        });
      }

      const imapCheck = validateMailHost(account.imap_host, 'IMAP');
      if (!imapCheck.ok) {
        return res.status(400).json({ success: false, error: imapCheck.error });
      }

      const chunkDays = Math.min(180, Math.max(30, Number(req.body?.chunkDays) || DEFAULT_SYNC_WINDOW_DAYS));
      const baseMs = account.oldest_synced_date
        ? Date.parse(account.oldest_synced_date)
        : Date.now() - DEFAULT_SYNC_WINDOW_DAYS * 24 * 60 * 60 * 1000;
      const beforeDate = new Date(Number.isFinite(baseMs) ? baseMs : Date.now() - DEFAULT_SYNC_WINDOW_DAYS * 24 * 60 * 60 * 1000);
      const sinceDate = new Date(beforeDate.getTime() - chunkDays * 24 * 60 * 60 * 1000);

      const { items: existingMessages } = await listMessagesForAccount(storageToken, account.id);
      const existingUidKeys = new Set<string>();
      const existingMsgIds = new Set<string>();
      existingMessages.forEach((m) => {
        if (m.imap_uid) existingUidKeys.add(`${account.id}:${m.folder}:${m.imap_uid}`);
        const mid = normalizeMessageId(m.message_id);
        if (mid) existingMsgIds.add(`${account.id}:${m.folder}:${mid}`);
      });

      const client = createImapClient(account, password);
      let totalFetched = 0;
      let totalSkipped = 0;

      try {
        await client.connect();
        const detected = await detectImapSpecialFolders(client, account);
        const foldersToBackfill: Array<{ remote: string; local: EmailMessageRecord['folder'] }> = [
          { remote: detected.inbox, local: 'inbox' },
        ];
        if (detected.sent) foldersToBackfill.push({ remote: detected.sent, local: 'sent' });

        for (const target of foldersToBackfill) {
          const result = await syncImapMailboxRange({
            client,
            storageToken,
            account,
            ownerUserId: admin.id,
            remoteFolder: target.remote,
            localFolder: target.local,
            sinceDate,
            beforeDate,
            maxCount: MAX_MESSAGES_PER_BACKFILL_CHUNK,
            existingUidKeys,
            existingMsgIds,
          });
          totalFetched += result.fetched;
          totalSkipped += result.skipped;
        }
      } catch (err: any) {
        return res.status(502).json({
          success: false,
          error: `Older history sync failed: ${err?.responseText || err?.message || 'IMAP error.'}`,
        });
      } finally {
        await client.logout().catch(() => null);
      }

      const nextOldestIso = sinceDate.toISOString();
      const updatedAccount = await saveAccountRecord(storageToken, {
        ...account,
        oldest_synced_date: nextOldestIso,
      });

      return res.json({
        success: true,
        fetchedCount: totalFetched,
        skippedDuplicates: totalSkipped,
        windowStart: nextOldestIso,
        windowEnd: beforeDate.toISOString(),
        oldestSyncedDate: nextOldestIso,
        hasMore: sinceDate.getFullYear() >= 2015,
        account: redactMailAccount(updatedAccount),
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to load older history.' });
    }
  });

  // 7. GET /api/mail/messages (list, Lark smart views, search operators, thread counts, paginated)
  router.get('/messages', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const accountId = String(req.query.accountId || '').trim() || undefined;
      const folderParam = String(req.query.folder || 'inbox').trim().toLowerCase();
      const viewParam = String(req.query.view || '').trim().toLowerCase();
      const activeFilter = viewParam || folderParam;
      const rawQ = String(req.query.q || '').trim();
      const page = Math.max(1, Number(req.query.page) || 1);
      const perPage = Math.min(100, Math.max(10, Number(req.query.perPage) || 40));

      const { items: allMsgs } = await listMessagesForAccount(storageToken, accountId);
      const nowMs = Date.now();

      const isActiveSnoozed = (m: EmailMessageRecord) => {
        if (!m.snoozed_until) return false;
        const ts = Date.parse(m.snoozed_until);
        return Number.isFinite(ts) && ts > nowMs;
      };

      // Build thread_count lookup across non-trashed account messages
      const threadCountMap = new Map<string, number>();
      for (const m of allMsgs) {
        if (m.is_trashed || m.folder === 'trash') continue;
        const tid = m.thread_id || m.id;
        threadCountMap.set(tid, (threadCountMap.get(tid) || 0) + 1);
      }

      // Compute folder & smart-view counts across the active account
      const counts = {
        inbox: 0,
        inboxUnread: 0,
        unread: 0,
        starred: 0,
        flagged: 0,
        attachments: 0,
        linked: 0,
        snoozed: 0,
        scheduled: 0,
        sent: 0,
        drafts: 0,
        archive: 0,
        trash: 0,
      };
      for (const m of allMsgs) {
        if (m.is_trashed || m.folder === 'trash') {
          counts.trash += 1;
          continue;
        }
        if (m.is_starred) counts.starred += 1;
        if (m.is_flagged) counts.flagged += 1;
        if (m.has_attachments) counts.attachments += 1;
        if (m.linked_case_id || m.linked_mortgage_id) counts.linked += 1;
        if (isActiveSnoozed(m)) counts.snoozed += 1;
        if (!m.is_read && m.folder !== 'sent' && m.folder !== 'drafts' && m.folder !== 'scheduled') {
          counts.unread += 1;
        }
        if (m.folder === 'drafts') {
          counts.drafts += 1;
        } else if (m.folder === 'scheduled' || m.schedule_status === 'scheduled') {
          counts.scheduled += 1;
        } else if (m.folder === 'sent') {
          counts.sent += 1;
        } else if (m.is_archived || m.folder === 'archive') {
          counts.archive += 1;
        } else {
          counts.inbox += 1;
          if (!m.is_read) counts.inboxUnread += 1;
        }
      }

      let filtered = allMsgs.filter((m) => {
        if (activeFilter === 'trash') return m.is_trashed || m.folder === 'trash';
        if (m.is_trashed || m.folder === 'trash') return false;
        if (activeFilter === 'unread') {
          return !m.is_read && m.folder !== 'sent' && m.folder !== 'drafts' && m.folder !== 'scheduled';
        }
        if (activeFilter === 'starred') return m.is_starred;
        if (activeFilter === 'flagged') return Boolean(m.is_flagged);
        if (activeFilter === 'attachments') return m.has_attachments;
        if (activeFilter === 'linked') return Boolean(m.linked_case_id || m.linked_mortgage_id);
        if (activeFilter === 'snoozed') return isActiveSnoozed(m);
        if (activeFilter === 'scheduled') return m.folder === 'scheduled' || m.schedule_status === 'scheduled';
        if (activeFilter === 'sent') return m.folder === 'sent';
        if (activeFilter === 'drafts') return m.folder === 'drafts';
        if (activeFilter === 'archive') return m.is_archived || m.folder === 'archive';
        if (activeFilter === 'all') return true;
        // Default: inbox (not archived, not trashed, not sent/drafts/scheduled, not actively snoozed)
        return m.folder === 'inbox' && !m.is_archived && !isActiveSnoozed(m);
      });

      if (rawQ) {
        const tokens = rawQ.split(/\s+/).filter(Boolean);
        const freeTerms: string[] = [];
        let fromFilter = '';
        let toFilter = '';
        let subjectFilter = '';
        let requireAttachment = false;
        let requireUnread = false;
        let requireFlagged = false;
        let requireStarred = false;
        let requireLinked = false;

        for (const tok of tokens) {
          const lower = tok.toLowerCase();
          if (lower.startsWith('from:')) {
            fromFilter = lower.slice(5);
          } else if (lower.startsWith('to:')) {
            toFilter = lower.slice(3);
          } else if (lower.startsWith('subject:')) {
            subjectFilter = lower.slice(8);
          } else if (lower === 'has:attachment' || lower === 'has:attachments') {
            requireAttachment = true;
          } else if (lower === 'is:unread') {
            requireUnread = true;
          } else if (lower === 'is:flagged') {
            requireFlagged = true;
          } else if (lower === 'is:starred') {
            requireStarred = true;
          } else if (lower === 'is:linked') {
            requireLinked = true;
          } else {
            freeTerms.push(lower);
          }
        }

        filtered = filtered.filter((m) => {
          if (requireAttachment && !m.has_attachments) return false;
          if (requireUnread && m.is_read) return false;
          if (requireFlagged && !m.is_flagged) return false;
          if (requireStarred && !m.is_starred) return false;
          if (requireLinked && !m.linked_case_id && !m.linked_mortgage_id) return false;
          if (fromFilter && !`${m.from_name} ${m.from_email}`.toLowerCase().includes(fromFilter)) return false;
          if (toFilter && !`${m.to_addresses} ${m.cc_addresses || ''}`.toLowerCase().includes(toFilter)) return false;
          if (subjectFilter && !String(m.subject || '').toLowerCase().includes(subjectFilter)) return false;

          if (freeTerms.length === 0) return true;
          const hay = [
            m.subject,
            m.from_name,
            m.from_email,
            m.to_addresses,
            m.cc_addresses,
            m.snippet,
            m.linked_case_label,
            m.linked_mortgage_label,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return freeTerms.every((term) => hay.includes(term));
        });
      }

      filtered.sort((a, b) => {
        if (activeFilter === 'scheduled') {
          const aSched = Date.parse(a.scheduled_send_at || a.date_sent || '') || 0;
          const bSched = Date.parse(b.scheduled_send_at || b.date_sent || '') || 0;
          return aSched - bSched;
        }
        const aMs = Date.parse(a.date_sent || a.created || '') || 0;
        const bMs = Date.parse(b.date_sent || b.created || '') || 0;
        return bMs - aMs;
      });

      const totalItems = filtered.length;
      const totalPages = Math.max(1, Math.ceil(totalItems / perPage));
      const startIdx = (page - 1) * perPage;
      const pageItems = filtered.slice(startIdx, startIdx + perPage).map((m) => ({
        ...m,
        thread_count: threadCountMap.get(m.thread_id || m.id) || 1,
        // Strip heavy body payloads & attachment base64 in list view for instant scrolling
        text_body: '',
        html_body: '',
        attachments_json: (m.attachments_json || []).map(({ contentBase64: _b64, ...meta }) => meta),
      }));

      return res.json({
        success: true,
        items: pageItems,
        page,
        perPage,
        totalItems,
        totalPages,
        counts,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to load messages.' });
    }
  });

  // 8. GET /api/mail/messages/:id (full message + thread context)
  router.get('/messages/:id', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const id = String(req.params.id || '').trim();
      const message = await getMessageById(storageToken, id);
      if (!message) {
        return res.status(404).json({ success: false, error: 'Email message not found.' });
      }

      const { items: accountMsgs } = await listMessagesForAccount(storageToken, message.account_id);
      const threadMessages = accountMsgs
        .filter((m) => m.thread_id && m.thread_id === message.thread_id && m.id !== message.id && !m.is_trashed)
        .sort((a, b) => (Date.parse(a.date_sent) || 0) - (Date.parse(b.date_sent) || 0))
        .map((m) => ({
          ...m,
          html_body: sanitizeEmailHtmlServer(m.html_body),
          attachments_json: (m.attachments_json || []).map(({ contentBase64: _b64, ...meta }) => meta),
        }));

      return res.json({
        success: true,
        message: {
          ...message,
          html_body: sanitizeEmailHtmlServer(message.html_body),
          attachments_json: (message.attachments_json || []).map(({ contentBase64: _b64, ...meta }) => meta),
        },
        threadMessages,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to load message details.' });
    }
  });

  // 9. POST /api/mail/drafts (save/update draft)
  router.post('/drafts', async (req: Request, res: Response) => {
    try {
      const admin = (req as any).mailAdmin as { id: string; email: string; name: string };
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const body = req.body || {};

      const { items: accounts } = await listAllAccounts(storageToken);
      const account = body.accountId
        ? accounts.find((a) => a.id === String(body.accountId).trim())
        : accounts[0];
      if (!account) {
        return res.status(400).json({
          success: false,
          error: 'Connect a cPanel email account in Mail Settings before saving drafts.',
        });
      }

      const rawAttachments: Array<{ filename: string; contentType: string; contentBase64: string }> =
        Array.isArray(body.attachments) ? body.attachments : [];
      const sanitizedAttachments: MailAttachmentMeta[] = rawAttachments.slice(0, 10).map((att, idx) => {
        const b64 = String(att.contentBase64 || '');
        const approxSize = Math.floor((b64.length * 3) / 4);
        return {
          index: idx,
          filename: sanitizeFilename(att.filename || `attachment-${idx + 1}`),
          contentType: String(att.contentType || 'application/octet-stream'),
          size: approxSize,
          ...(approxSize <= MAX_STORED_INLINE_ATTACHMENT_BYTES ? { contentBase64: b64 } : {}),
        };
      });

      const subject = String(body.subject || '').trim() || '(No Subject)';
      const textBody = String(body.text_body || body.body || '').slice(0, 200000);
      const htmlBody = sanitizeEmailHtmlServer(String(body.html_body || ''));
      const nowIso = new Date().toISOString();

      const draftPayload: Omit<EmailMessageRecord, 'id'> = {
        account_id: account.id,
        owner_user_id: admin.id,
        folder: 'drafts',
        message_id: String(body.message_id || `draft:${crypto.randomUUID()}`),
        thread_id: String(body.thread_id || deriveThreadId(subject, `draft:${Date.now()}`, body.in_reply_to, body.references)),
        in_reply_to: String(body.in_reply_to || '').trim() || undefined,
        references: String(body.references || '').trim() || undefined,
        from_name: account.display_name || admin.name,
        from_email: account.email_address,
        to_addresses: String(body.to || body.to_addresses || '').trim(),
        cc_addresses: String(body.cc || body.cc_addresses || '').trim() || undefined,
        bcc_addresses: String(body.bcc || body.bcc_addresses || '').trim() || undefined,
        subject,
        snippet: buildSnippet(textBody, htmlBody),
        text_body: textBody,
        html_body: htmlBody,
        date_sent: nowIso,
        is_read: true,
        is_starred: false,
        is_archived: false,
        is_trashed: false,
        has_attachments: sanitizedAttachments.length > 0,
        attachments_json: sanitizedAttachments,
        linked_case_id: String(body.linked_case_id || '').trim() || undefined,
        linked_case_label: String(body.linked_case_label || '').trim() || undefined,
        linked_mortgage_id: String(body.linked_mortgage_id || '').trim() || undefined,
        linked_mortgage_collection: (String(body.linked_mortgage_collection || '').trim() as any) || '',
        linked_mortgage_label: String(body.linked_mortgage_label || '').trim() || undefined,
      };

      const draftId = String(body.id || body.draftId || '').trim();
      const saved = draftId
        ? await updateMessageRecord(storageToken, draftId, draftPayload)
        : await createMessageRecord(storageToken, draftPayload);

      return res.json({ success: true, draft: saved });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to save draft.' });
    }
  });

  // Helper: Deliver a prepared email via cPanel SMTP + fail-soft APPEND to IMAP Sent
  async function deliverViaSmtpAndAppendSent(params: {
    account: MailAccountRecord;
    password: string;
    to: string;
    cc?: string;
    bcc?: string;
    subject: string;
    textBody: string;
    htmlBody: string;
    inReplyTo?: string;
    references?: string;
    smtpAttachments: Array<{ filename: string; content: Buffer; contentType: string }>;
  }): Promise<{ messageId: string; appendedToSent: boolean }> {
    const {
      account,
      password,
      to,
      cc,
      bcc,
      subject,
      textBody,
      htmlBody,
      inReplyTo,
      references,
      smtpAttachments,
    } = params;

    const mailOptions: SendMailOptions = {
      from: account.display_name
        ? `"${account.display_name.replace(/"/g, '')}" <${account.email_address}>`
        : account.email_address,
      to,
      ...(cc ? { cc } : {}),
      ...(bcc ? { bcc } : {}),
      subject,
      text: textBody || undefined,
      html: htmlBody || undefined,
      attachDataUrls: true,
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(references ? { references } : {}),
      attachments: smtpAttachments,
    };

    const transport = createSmtpTransport(account, password);
    let sentInfo: any;
    try {
      sentInfo = await transport.sendMail(mailOptions);
    } finally {
      transport.close();
    }

    let appendedToSent = false;
    try {
      const mimeTransport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
      const compiled = await mimeTransport.sendMail({
        ...mailOptions,
        messageId: sentInfo?.messageId,
      });
      const rawMime = Buffer.isBuffer(compiled.message) ? compiled.message : null;
      if (rawMime && validateMailHost(account.imap_host, 'IMAP').ok) {
        const client = createImapClient(account, password);
        try {
          await client.connect();
          const folders = await detectImapSpecialFolders(client, account);
          if (folders.sent) {
            await client.append(folders.sent, rawMime, ['\\Seen'], new Date());
            appendedToSent = true;
          }
        } catch {
          // Fail-soft: email was already delivered via SMTP
        } finally {
          await client.logout().catch(() => null);
        }
      }
    } catch {
      // Ignore MIME compile/append errors; email was sent via SMTP
    }

    const finalMsgId = normalizeMessageId(sentInfo?.messageId) || `sent:${crypto.randomUUID()}`;
    return { messageId: finalMsgId, appendedToSent };
  }

  // 10. POST /api/mail/messages/send (Send immediately via cPanel SMTP OR queue scheduled send)
  router.post('/messages/send', async (req: Request, res: Response) => {
    try {
      const admin = (req as any).mailAdmin as { id: string; email: string; name: string };
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const body = req.body || {};

      const { items: accounts } = await listAllAccounts(storageToken);
      const account = body.accountId
        ? accounts.find((a) => a.id === String(body.accountId).trim())
        : accounts.find((a) => a.is_default_account) || accounts[0];
      if (!account) {
        return res.status(400).json({
          success: false,
          error: 'No cPanel email account connected. Configure your account in Mail Settings first.',
        });
      }

      const to = String(body.to || body.to_addresses || '').trim();
      const cc = String(body.cc || body.cc_addresses || '').trim();
      const bcc = String(body.bcc || body.bcc_addresses || '').trim();
      const subject = String(body.subject || '').trim() || '(No Subject)';
      const textBody = String(body.text_body || body.body || '').slice(0, 200000);
      const htmlBody = sanitizeEmailHtmlServer(String(body.html_body || ''));
      const inReplyTo = String(body.in_reply_to || '').trim();
      const references = String(body.references || '').trim();
      const scheduledSendAtRaw = String(body.scheduled_send_at || '').trim();

      if (!to) {
        return res.status(400).json({ success: false, error: 'At least one recipient (To) is required.' });
      }

      const rawAttachments: Array<{ filename: string; contentType?: string; contentBase64: string }> =
        Array.isArray(body.attachments) ? body.attachments : [];
      let totalAttBytes = 0;
      const smtpAttachments: Array<{ filename: string; content: Buffer; contentType: string }> = [];
      const storedAttachmentsMeta: MailAttachmentMeta[] = [];

      for (let i = 0; i < rawAttachments.slice(0, 15).length; i += 1) {
        const att = rawAttachments[i];
        const b64 = String(att?.contentBase64 || '').replace(/^data:[^;]+;base64,/, '');
        if (!b64) continue;
        const buf = Buffer.from(b64, 'base64');
        if (buf.length > MAX_ATTACHMENT_BYTES) {
          return res.status(400).json({
            success: false,
            error: `Attachment "${att.filename || 'file'}" exceeds the 10 MB per-file limit.`,
          });
        }
        totalAttBytes += buf.length;
        if (totalAttBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
          return res.status(400).json({
            success: false,
            error: 'Total attachment size exceeds the 20 MB limit.',
          });
        }
        const safeName = sanitizeFilename(att.filename || `attachment-${i + 1}`);
        const contentType = String(att.contentType || 'application/octet-stream');
        smtpAttachments.push({ filename: safeName, content: buf, contentType });
        storedAttachmentsMeta.push({
          index: storedAttachmentsMeta.length,
          filename: safeName,
          contentType,
          size: buf.length,
          ...(buf.length <= MAX_STORED_INLINE_ATTACHMENT_BYTES ? { contentBase64: b64 } : {}),
        });
      }

      // Check if this is a Scheduled Send (queued for future delivery)
      if (scheduledSendAtRaw) {
        const scheduledMs = Date.parse(scheduledSendAtRaw);
        if (!Number.isFinite(scheduledMs) || scheduledMs <= Date.now() + 30 * 1000) {
          return res.status(400).json({
            success: false,
            error: 'Scheduled send time must be at least 1 minute in the future.',
          });
        }
        const scheduledIso = new Date(scheduledMs).toISOString();
        const schedMsgId = `scheduled:${crypto.randomUUID()}`;
        const threadId = deriveThreadId(subject, schedMsgId, inReplyTo, references);
        const queuedRecord = await createMessageRecord(storageToken, {
          account_id: account.id,
          owner_user_id: admin.id,
          folder: 'scheduled',
          message_id: schedMsgId,
          thread_id: threadId,
          in_reply_to: normalizeMessageId(inReplyTo) || undefined,
          references: references || undefined,
          from_name: account.display_name || admin.name,
          from_email: account.email_address,
          to_addresses: to,
          cc_addresses: cc || undefined,
          bcc_addresses: bcc || undefined,
          subject,
          snippet: buildSnippet(textBody, htmlBody),
          text_body: textBody,
          html_body: htmlBody,
          date_sent: scheduledIso,
          is_read: true,
          is_starred: false,
          is_flagged: false,
          is_archived: false,
          is_trashed: false,
          scheduled_send_at: scheduledIso,
          schedule_status: 'scheduled',
          has_attachments: storedAttachmentsMeta.length > 0,
          attachments_json: storedAttachmentsMeta,
          linked_case_id: String(body.linked_case_id || '').trim() || undefined,
          linked_case_label: String(body.linked_case_label || '').trim() || undefined,
          linked_mortgage_id: String(body.linked_mortgage_id || '').trim() || undefined,
          linked_mortgage_collection: (String(body.linked_mortgage_collection || '').trim() as any) || '',
          linked_mortgage_label: String(body.linked_mortgage_label || '').trim() || undefined,
        });

        const draftId = String(body.draftId || '').trim();
        if (draftId) {
          await deleteMessageRecord(storageToken, draftId).catch(() => null);
        }

        return res.json({
          success: true,
          scheduled: true,
          appendedToSent: false,
          message: queuedRecord,
        });
      }

      const password = decryptMailSecret(account.encrypted_password);
      if (!password) {
        return res.status(400).json({
          success: false,
          error: 'Mailbox password must be re-saved in Mail Settings before sending.',
        });
      }

      const smtpCheck = validateMailHost(account.smtp_host, 'SMTP');
      if (!smtpCheck.ok) {
        return res.status(400).json({ success: false, error: smtpCheck.error });
      }

      let delivery: { messageId: string; appendedToSent: boolean };
      try {
        delivery = await deliverViaSmtpAndAppendSent({
          account,
          password,
          to,
          cc: cc || undefined,
          bcc: bcc || undefined,
          subject,
          textBody,
          htmlBody,
          inReplyTo: inReplyTo || undefined,
          references: references || undefined,
          smtpAttachments,
        });
      } catch (err: any) {
        return res.status(502).json({
          success: false,
          error: `SMTP send failed: ${err?.response || err?.message || 'Unable to deliver message via cPanel SMTP.'}`,
        });
      }

      const threadId = deriveThreadId(subject, delivery.messageId, inReplyTo, references);
      const sentRecord = await createMessageRecord(storageToken, {
        account_id: account.id,
        owner_user_id: admin.id,
        folder: 'sent',
        remote_folder: account.sent_folder || 'INBOX.Sent',
        message_id: delivery.messageId,
        thread_id: threadId,
        in_reply_to: normalizeMessageId(inReplyTo) || undefined,
        references: references || undefined,
        from_name: account.display_name || admin.name,
        from_email: account.email_address,
        to_addresses: to,
        cc_addresses: cc || undefined,
        bcc_addresses: bcc || undefined,
        subject,
        snippet: buildSnippet(textBody, htmlBody),
        text_body: textBody,
        html_body: htmlBody,
        date_sent: new Date().toISOString(),
        is_read: true,
        is_starred: false,
        is_flagged: false,
        is_archived: false,
        is_trashed: false,
        schedule_status: '',
        has_attachments: storedAttachmentsMeta.length > 0,
        attachments_json: storedAttachmentsMeta,
        linked_case_id: String(body.linked_case_id || '').trim() || undefined,
        linked_case_label: String(body.linked_case_label || '').trim() || undefined,
        linked_mortgage_id: String(body.linked_mortgage_id || '').trim() || undefined,
        linked_mortgage_collection: (String(body.linked_mortgage_collection || '').trim() as any) || '',
        linked_mortgage_label: String(body.linked_mortgage_label || '').trim() || undefined,
      });

      const draftId = String(body.draftId || '').trim();
      if (draftId) {
        await deleteMessageRecord(storageToken, draftId).catch(() => null);
      }

      return res.json({
        success: true,
        scheduled: false,
        message: sentRecord,
        appendedToSent: delivery.appendedToSent,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to send email.' });
    }
  });

  // 10b. POST /api/mail/messages/bulk (Lark-style bulk triage actions)
  router.post('/messages/bulk', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const body = req.body || {};
      const ids: string[] = Array.isArray(body.ids)
        ? body.ids.map((v: any) => String(v || '').trim()).filter(Boolean).slice(0, 100)
        : [];
      const action = String(body.action || '').trim().toLowerCase();

      if (ids.length === 0) {
        return res.status(400).json({ success: false, error: 'Select at least one message.' });
      }

      const validActions = new Set([
        'mark_read',
        'mark_unread',
        'star',
        'unstar',
        'flag',
        'unflag',
        'archive',
        'unarchive',
        'snooze',
        'unsnooze',
        'move',
        'delete',
        'permanent_delete',
      ]);
      if (!validActions.has(action)) {
        return res.status(400).json({ success: false, error: 'Unsupported bulk mail action.' });
      }

      let snoozeIso = '';
      if (action === 'snooze') {
        const parsedMs = Date.parse(String(body.snoozed_until || ''));
        if (!Number.isFinite(parsedMs) || parsedMs <= Date.now()) {
          return res.status(400).json({ success: false, error: 'Snooze date/time must be in the future.' });
        }
        snoozeIso = new Date(parsedMs).toISOString();
      }

      const targetFolder = String(body.folder || '').trim().toLowerCase();
      if (action === 'move' && !['inbox', 'archive', 'trash'].includes(targetFolder)) {
        return res.status(400).json({ success: false, error: 'Target folder must be inbox, archive, or trash.' });
      }

      let updatedCount = 0;
      for (const id of ids) {
        const existing = await getMessageById(storageToken, id);
        if (!existing) continue;

        if (action === 'permanent_delete' || (action === 'delete' && (existing.folder === 'trash' || existing.folder === 'drafts'))) {
          await deleteMessageRecord(storageToken, id);
          updatedCount += 1;
          continue;
        }

        const patch: Partial<EmailMessageRecord> = {};
        if (action === 'mark_read') patch.is_read = true;
        if (action === 'mark_unread') patch.is_read = false;
        if (action === 'star') patch.is_starred = true;
        if (action === 'unstar') patch.is_starred = false;
        if (action === 'flag') patch.is_flagged = true;
        if (action === 'unflag') patch.is_flagged = false;
        if (action === 'archive') {
          patch.is_archived = true;
          patch.is_trashed = false;
          patch.folder = 'archive';
          patch.snoozed_until = '';
        }
        if (action === 'unarchive') {
          patch.is_archived = false;
          patch.is_trashed = false;
          patch.folder = 'inbox';
        }
        if (action === 'snooze') {
          patch.snoozed_until = snoozeIso;
          patch.is_archived = false;
          patch.is_trashed = false;
          if (existing.folder === 'archive' || existing.folder === 'trash') {
            patch.folder = 'inbox';
          }
        }
        if (action === 'unsnooze') {
          patch.snoozed_until = '';
        }
        if (action === 'move') {
          patch.folder = targetFolder as EmailMessageRecord['folder'];
          patch.is_archived = targetFolder === 'archive';
          patch.is_trashed = targetFolder === 'trash';
          if (targetFolder !== 'inbox') patch.snoozed_until = '';
        }
        if (action === 'delete') {
          patch.folder = 'trash';
          patch.is_trashed = true;
          patch.is_archived = false;
          patch.snoozed_until = '';
        }

        await updateMessageRecord(storageToken, id, patch);
        updatedCount += 1;
      }

      return res.json({ success: true, updatedCount });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Bulk action failed.' });
    }
  });

  // 10c. POST /api/mail/messages/:id/send-scheduled (Dispatch a queued scheduled email immediately)
  router.post('/messages/:id/send-scheduled', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const id = String(req.params.id || '').trim();
      const queued = await getMessageById(storageToken, id);
      if (!queued || (queued.folder !== 'scheduled' && queued.schedule_status !== 'scheduled')) {
        return res.status(404).json({ success: false, error: 'Scheduled message not found.' });
      }

      const { items: accounts } = await listAllAccounts(storageToken);
      const account = accounts.find((a) => a.id === queued.account_id) || accounts[0];
      if (!account) {
        return res.status(400).json({ success: false, error: 'Connected cPanel account not found.' });
      }
      const password = decryptMailSecret(account.encrypted_password);
      if (!password) {
        return res.status(400).json({ success: false, error: 'Re-save cPanel mailbox password in Settings.' });
      }
      const smtpCheck = validateMailHost(account.smtp_host, 'SMTP');
      if (!smtpCheck.ok) {
        return res.status(400).json({ success: false, error: smtpCheck.error });
      }

      const smtpAttachments = (queued.attachments_json || [])
        .filter((a) => Boolean(a.contentBase64))
        .map((a) => ({
          filename: a.filename,
          content: Buffer.from(String(a.contentBase64 || ''), 'base64'),
          contentType: a.contentType || 'application/octet-stream',
        }));

      const delivery = await deliverViaSmtpAndAppendSent({
        account,
        password,
        to: queued.to_addresses,
        cc: queued.cc_addresses,
        bcc: queued.bcc_addresses,
        subject: queued.subject,
        textBody: queued.text_body,
        htmlBody: queued.html_body,
        inReplyTo: queued.in_reply_to,
        references: queued.references,
        smtpAttachments,
      });

      const updated = await updateMessageRecord(storageToken, queued.id, {
        folder: 'sent',
        remote_folder: account.sent_folder || 'INBOX.Sent',
        message_id: delivery.messageId,
        date_sent: new Date().toISOString(),
        schedule_status: 'sent',
        scheduled_send_at: '',
      });

      return res.json({
        success: true,
        message: updated,
        appendedToSent: delivery.appendedToSent,
      });
    } catch (err: any) {
      return res.status(502).json({
        success: false,
        error: `Failed to send scheduled email: ${err?.response || err?.message || 'SMTP error.'}`,
      });
    }
  });

  // 10d. POST /api/mail/messages/:id/cancel-schedule (Cancel schedule & move back to Drafts)
  router.post('/messages/:id/cancel-schedule', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const id = String(req.params.id || '').trim();
      const queued = await getMessageById(storageToken, id);
      if (!queued || (queued.folder !== 'scheduled' && queued.schedule_status !== 'scheduled')) {
        return res.status(404).json({ success: false, error: 'Scheduled message not found.' });
      }

      const updated = await updateMessageRecord(storageToken, queued.id, {
        folder: 'drafts',
        schedule_status: 'cancelled',
        scheduled_send_at: '',
        date_sent: new Date().toISOString(),
      });

      return res.json({ success: true, draft: updated });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to cancel scheduled send.' });
    }
  });

  // 11. PATCH /api/mail/messages/:id (read/star/flag/snooze/archive/trash + Case/Mortgage link + fail-soft IMAP flag sync)
  router.patch('/messages/:id', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const id = String(req.params.id || '').trim();
      const existing = await getMessageById(storageToken, id);
      if (!existing) {
        return res.status(404).json({ success: false, error: 'Email message not found.' });
      }

      const body = req.body || {};
      const patch: Partial<EmailMessageRecord> = {};

      if (typeof body.is_read === 'boolean') patch.is_read = body.is_read;
      if (typeof body.is_starred === 'boolean') patch.is_starred = body.is_starred;
      if (typeof body.is_flagged === 'boolean') patch.is_flagged = body.is_flagged;
      if (body.snoozed_until !== undefined) {
        const rawSnooze = String(body.snoozed_until || '').trim();
        if (!rawSnooze) {
          patch.snoozed_until = '';
        } else {
          const parsedMs = Date.parse(rawSnooze);
          if (!Number.isFinite(parsedMs) || parsedMs <= Date.now()) {
            return res.status(400).json({ success: false, error: 'Snooze time must be in the future.' });
          }
          patch.snoozed_until = new Date(parsedMs).toISOString();
          patch.is_archived = false;
          patch.is_trashed = false;
        }
      }
      if (typeof body.is_archived === 'boolean') {
        patch.is_archived = body.is_archived;
        if (body.is_archived) {
          patch.folder = 'archive';
          patch.is_trashed = false;
          patch.snoozed_until = '';
        } else if (existing.folder === 'archive') {
          patch.folder = 'inbox';
        }
      }
      if (typeof body.is_trashed === 'boolean') {
        patch.is_trashed = body.is_trashed;
        if (body.is_trashed) {
          patch.folder = 'trash';
          patch.is_archived = false;
          patch.snoozed_until = '';
        } else if (existing.folder === 'trash') {
          patch.folder = 'inbox';
        }
      }
      if (
        typeof body.folder === 'string' &&
        ['inbox', 'sent', 'drafts', 'scheduled', 'archive', 'trash'].includes(body.folder)
      ) {
        patch.folder = body.folder as EmailMessageRecord['folder'];
        patch.is_archived = body.folder === 'archive';
        patch.is_trashed = body.folder === 'trash';
        if (body.folder !== 'inbox') patch.snoozed_until = '';
      }

      if (body.linked_case_id !== undefined) {
        patch.linked_case_id = String(body.linked_case_id || '').trim();
        patch.linked_case_label = String(body.linked_case_label || '').trim();
      }
      if (body.linked_mortgage_id !== undefined) {
        patch.linked_mortgage_id = String(body.linked_mortgage_id || '').trim();
        patch.linked_mortgage_collection = (String(body.linked_mortgage_collection || '').trim() as any) || '';
        patch.linked_mortgage_label = String(body.linked_mortgage_label || '').trim();
      }

      const updated = await updateMessageRecord(storageToken, id, patch);

      // Fail-soft IMAP flag sync in background (never fails the HTTP response)
      if (
        existing.imap_uid &&
        (typeof body.is_read === 'boolean' || typeof body.is_starred === 'boolean' || typeof body.is_flagged === 'boolean')
      ) {
        void (async () => {
          try {
            const { items: accounts } = await listAllAccounts(storageToken);
            const account = accounts.find((a) => a.id === existing.account_id);
            const password = account ? decryptMailSecret(account.encrypted_password) : '';
            if (!account || !password || !validateMailHost(account.imap_host, 'IMAP').ok) return;
            const client = createImapClient(account, password);
            try {
              await client.connect();
              const lock = await client.getMailboxLock(existing.remote_folder || 'INBOX');
              try {
                if (typeof body.is_read === 'boolean') {
                  if (body.is_read) {
                    await client.messageFlagsAdd(String(existing.imap_uid), ['\\Seen'], { uid: true });
                  } else {
                    await client.messageFlagsRemove(String(existing.imap_uid), ['\\Seen'], { uid: true });
                  }
                }
                if (typeof body.is_starred === 'boolean' || typeof body.is_flagged === 'boolean') {
                  const wantFlag = Boolean(updated?.is_starred || updated?.is_flagged);
                  if (wantFlag) {
                    await client.messageFlagsAdd(String(existing.imap_uid), ['\\Flagged'], { uid: true });
                  } else {
                    await client.messageFlagsRemove(String(existing.imap_uid), ['\\Flagged'], { uid: true });
                  }
                }
              } finally {
                lock.release();
              }
            } finally {
              await client.logout().catch(() => null);
            }
          } catch {
            // Fail-soft
          }
        })();
      }

      return res.json({ success: true, message: updated });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to update message.' });
    }
  });

  // 12. DELETE /api/mail/messages/:id (Move to Trash, or permanent delete if already in Trash/Drafts)
  router.delete('/messages/:id', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const id = String(req.params.id || '').trim();
      const permanent = String(req.query.permanent || '').toLowerCase() === 'true';
      const existing = await getMessageById(storageToken, id);
      if (!existing) {
        return res.status(404).json({ success: false, error: 'Email message not found.' });
      }

      if (permanent || existing.folder === 'trash' || existing.folder === 'drafts') {
        await deleteMessageRecord(storageToken, id);
        return res.json({ success: true, deleted: true });
      }

      const trashed = await updateMessageRecord(storageToken, id, {
        folder: 'trash',
        is_trashed: true,
        is_archived: false,
      });
      return res.json({ success: true, deleted: false, message: trashed });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to delete message.' });
    }
  });

  // 13. GET /api/mail/messages/:id/attachments/:index (Download attachment)
  router.get('/messages/:id/attachments/:index', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const id = String(req.params.id || '').trim();
      const attIndex = Number(req.params.index);
      if (!Number.isInteger(attIndex) || attIndex < 0) {
        return res.status(400).json({ success: false, error: 'Invalid attachment index.' });
      }

      const msg = await getMessageById(storageToken, id);
      if (!msg) {
        return res.status(404).json({ success: false, error: 'Email message not found.' });
      }

      const meta = (msg.attachments_json || [])[attIndex];
      if (!meta) {
        return res.status(404).json({ success: false, error: 'Attachment not found.' });
      }

      let fileBuffer: Buffer | null = null;
      if (meta.contentBase64) {
        fileBuffer = Buffer.from(meta.contentBase64, 'base64');
      } else if (msg.imap_uid) {
        // Fetch live from cPanel IMAP on demand for larger attachments
        const { items: accounts } = await listAllAccounts(storageToken);
        const account = accounts.find((a) => a.id === msg.account_id);
        const password = account ? decryptMailSecret(account.encrypted_password) : '';
        if (account && password && validateMailHost(account.imap_host, 'IMAP').ok) {
          const client = createImapClient(account, password);
          try {
            await client.connect();
            const lock = await client.getMailboxLock(msg.remote_folder || 'INBOX');
            try {
              const fetched = await client.fetchOne(String(msg.imap_uid), { source: true }, { uid: true });
              if (fetched && typeof fetched === 'object' && 'source' in fetched && fetched.source) {
                const parsed = await simpleParser(fetched.source);
                const att = parsed.attachments?.[attIndex];
                if (att?.content && Buffer.isBuffer(att.content)) {
                  fileBuffer = att.content;
                }
              }
            } finally {
              lock.release();
            }
          } finally {
            await client.logout().catch(() => null);
          }
        }
      }

      if (!fileBuffer) {
        return res.status(404).json({
          success: false,
          error: 'Attachment binary is no longer available on the mail server.',
        });
      }

      const safeFilename = sanitizeFilename(meta.filename || `attachment-${attIndex + 1}`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', meta.contentType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      return res.send(fileBuffer);
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to download attachment.' });
    }
  });

  // 14. GET /api/mail/link-targets (Search Cases, FTB, OPB, and Centenary Mortgages for linking)
  router.get('/link-targets', async (req: Request, res: Response) => {
    try {
      const storageToken = await getStorageToken((req as any).mailCallerToken);
      const q = String(req.query.q || '').trim().toLowerCase();
      const type = String(req.query.type || 'all').trim().toLowerCase();

      const results: {
        cases: Array<{ id: string; label: string; subtitle: string }>;
        mortgages: Array<{
          id: string;
          collection: 'ftb_mortgages' | 'opb_mortgages' | 'centenary_mortgage_cases';
          bank: string;
          label: string;
          subtitle: string;
        }>;
      } = { cases: [], mortgages: [] };

      if (type === 'all' || type === 'cases') {
        const pbCases = await deps.pbListCollectionWithMeta<any>('cases', storageToken, {
          perPage: '200',
          sort: '-updated',
          fields: 'id,file_number,case_number,case_title,parties,client_name,branch_name',
        });
        const localDb = deps.readDatabase();
        const caseSource = pbCases.ok && pbCases.items.length > 0
          ? pbCases.items
          : Array.isArray(localDb?.cases)
            ? localDb.cases
            : [];

        results.cases = caseSource
          .map((c: any) => {
            const ref = String(c?.file_number || c?.fileNumber || c?.case_number || c?.caseNumber || c?.id || '').trim();
            const title = String(c?.case_title || c?.caseTitle || c?.parties || c?.client_name || '').trim();
            const branch = String(c?.branch_name || c?.branchName || '').trim();
            return {
              id: String(c?.id || ''),
              label: [ref, title].filter(Boolean).join(' — ').slice(0, 140) || String(c?.id || ''),
              subtitle: branch || 'Litigation Matter',
            };
          })
          .filter((item: { id: string; label: string; subtitle: string }) => {
            if (!item.id) return false;
            if (!q) return true;
            return `${item.label} ${item.subtitle}`.toLowerCase().includes(q);
          })
          .slice(0, 25);
      }

      if (type === 'all' || type === 'mortgages') {
        const [ftbRes, opbRes, centRes] = await Promise.all([
          deps.pbListCollectionWithMeta<any>('ftb_mortgages', storageToken, {
            perPage: '150',
            sort: '-updated',
            fields: 'id,borrower_name,prn,property_description,bank_branch_station',
          }),
          deps.pbListCollectionWithMeta<any>('opb_mortgages', storageToken, {
            perPage: '150',
            sort: '-updated',
            fields: 'id,borrower_name,prn,property_description,bank_branch_station',
          }),
          deps.pbListCollectionWithMeta<any>('centenary_mortgage_cases', storageToken, {
            perPage: '150',
            sort: '-updated',
            fields: 'id,client_name,borrower_name,rim_no,property_description,branch_name',
          }),
        ]);

        const mortgageItems: typeof results.mortgages = [];
        for (const r of ftbRes.items || []) {
          const borrower = String(r?.borrower_name || '').trim();
          const prn = String(r?.prn || '').trim();
          const desc = String(r?.property_description || '').trim();
          mortgageItems.push({
            id: String(r?.id || ''),
            collection: 'ftb_mortgages',
            bank: 'Finance Trust Bank',
            label: `${borrower || 'FTB Mortgage'}${prn ? ` (PRN: ${prn})` : ''}`.slice(0, 140),
            subtitle: `FTB · ${desc || r?.bank_branch_station || 'Mortgage File'}`.slice(0, 120),
          });
        }
        for (const r of opbRes.items || []) {
          const borrower = String(r?.borrower_name || '').trim();
          const prn = String(r?.prn || '').trim();
          const desc = String(r?.property_description || '').trim();
          mortgageItems.push({
            id: String(r?.id || ''),
            collection: 'opb_mortgages',
            bank: 'Opportunity Bank',
            label: `${borrower || 'OPB Mortgage'}${prn ? ` (PRN: ${prn})` : ''}`.slice(0, 140),
            subtitle: `OPB · ${desc || r?.bank_branch_station || 'Mortgage File'}`.slice(0, 120),
          });
        }
        for (const r of centRes.items || []) {
          const client = String(r?.client_name || r?.borrower_name || '').trim();
          const rim = String(r?.rim_no || '').trim();
          const desc = String(r?.property_description || '').trim();
          mortgageItems.push({
            id: String(r?.id || ''),
            collection: 'centenary_mortgage_cases',
            bank: 'Centenary Bank',
            label: `${client || 'Centenary Mortgage'}${rim ? ` (RIM: ${rim})` : ''}`.slice(0, 140),
            subtitle: `Centenary · ${desc || r?.branch_name || 'Mortgage File'}`.slice(0, 120),
          });
        }

        results.mortgages = mortgageItems
          .filter((item) => {
            if (!item.id) return false;
            if (!q) return true;
            return `${item.label} ${item.subtitle} ${item.bank}`.toLowerCase().includes(q);
          })
          .slice(0, 30);
      }

      return res.json({ success: true, ...results });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to load link targets.' });
    }
  });

  // Fail-soft non-blocking background processor for due scheduled emails
  let scheduledSweepInFlight = false;
  const scheduledSweepTimer = setInterval(() => {
    if (scheduledSweepInFlight) return;
    scheduledSweepInFlight = true;
    void (async () => {
      try {
        const local = readLocalMailStore();
        const nowMs = Date.now();
        const hasLocalDue = local.email_messages.some(
          (m) =>
            (m.folder === 'scheduled' || m.schedule_status === 'scheduled') &&
            m.scheduled_send_at &&
            Date.parse(m.scheduled_send_at) <= nowMs
        );
        if (!hasLocalDue) return;

        const storageToken = await getStorageToken();
        const { items: accounts } = await listAllAccounts(storageToken);
        const { items: allMsgs } = await listMessagesForAccount(storageToken);
        const dueList = allMsgs.filter(
          (m) =>
            (m.folder === 'scheduled' || m.schedule_status === 'scheduled') &&
            m.scheduled_send_at &&
            Date.parse(m.scheduled_send_at) <= Date.now()
        );

        for (const queued of dueList.slice(0, 5)) {
          const account = accounts.find((a) => a.id === queued.account_id);
          const password = account ? decryptMailSecret(account.encrypted_password) : '';
          if (!account || !password || !validateMailHost(account.smtp_host, 'SMTP').ok) {
            continue;
          }
          try {
            const smtpAttachments = (queued.attachments_json || [])
              .filter((a) => Boolean(a.contentBase64))
              .map((a) => ({
                filename: a.filename,
                content: Buffer.from(String(a.contentBase64 || ''), 'base64'),
                contentType: a.contentType || 'application/octet-stream',
              }));
            const delivery = await deliverViaSmtpAndAppendSent({
              account,
              password,
              to: queued.to_addresses,
              cc: queued.cc_addresses,
              bcc: queued.bcc_addresses,
              subject: queued.subject,
              textBody: queued.text_body,
              htmlBody: queued.html_body,
              inReplyTo: queued.in_reply_to,
              references: queued.references,
              smtpAttachments,
            });
            await updateMessageRecord(storageToken, queued.id, {
              folder: 'sent',
              remote_folder: account.sent_folder || 'INBOX.Sent',
              message_id: delivery.messageId,
              date_sent: new Date().toISOString(),
              schedule_status: 'sent',
              scheduled_send_at: '',
            });
          } catch {
            await updateMessageRecord(storageToken, queued.id, {
              schedule_status: 'failed',
            }).catch(() => null);
          }
        }
      } catch {
        // Fail-soft: never crash or impact server health
      } finally {
        scheduledSweepInFlight = false;
      }
    })();
  }, 60_000);
  if (typeof scheduledSweepTimer.unref === 'function') {
    scheduledSweepTimer.unref();
  }

  return router;
}
