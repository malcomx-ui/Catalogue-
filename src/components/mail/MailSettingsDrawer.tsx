import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  PenLine,
  Server,
  Bold,
  Italic,
  Underline,
  Link2,
  Minus,
  Sparkles,
  Eye,
  Code2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Plus,
  Trash2,
  ShieldCheck,
  Save,
  Star,
  ImagePlus,
  Database,
  ExternalLink,
  KeyRound,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
  RefreshCw,
} from 'lucide-react';
import {
  MailService,
  buildSandboxedEmailDocument,
  formatBytesCompact,
  htmlToPlainText,
  sanitizeSignatureHtmlClient,
  type MailAccount,
  type MailStorageStatus,
} from '../../services/mailService';

export type MailSettingsTab = 'signature' | 'accounts';

export interface MailSettingsDrawerProps {
  isOpen: boolean;
  initialTab?: MailSettingsTab;
  accounts: MailAccount[];
  activeAccountId: string;
  storageStatus?: MailStorageStatus | null;
  bootstrappingStorage?: boolean;
  onBootstrapStorage?: () => Promise<void>;
  onStorageStatusChange?: (status: MailStorageStatus) => void;
  onClose: () => void;
  onAccountsUpdated: (accounts: MailAccount[], preferredAccountId?: string) => void;
  onNotify: (notice: { type: 'success' | 'error'; text: string }) => void;
}

interface AccountFormState {
  id?: string;
  display_name: string;
  email_address: string;
  username: string;
  password: string;
  imap_host: string;
  imap_port: number;
  imap_secure: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  sync_window_days: number;
  is_default_account: boolean;
}

const EMPTY_ACCOUNT_FORM: AccountFormState = {
  display_name: '',
  email_address: '',
  username: '',
  password: '',
  imap_host: 'mail.mkadvocates.ug',
  imap_port: 993,
  imap_secure: true,
  smtp_host: 'mail.mkadvocates.ug',
  smtp_port: 465,
  smtp_secure: true,
  sync_window_days: 90,
  is_default_account: false,
};

const MAX_SIGNATURE_LOGO_BYTES = 500 * 1024; // 500 KB

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Failed to read "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

function rasterizeSvgFileToPngDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Failed to read "${file.name}".`));
    reader.onload = () => {
      const rawSvg = String(reader.result || '');
      // Strip scripts, foreignObject, and inline event handlers before rasterizing
      const cleanedSvg = rawSvg
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
        .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/(href|xlink:href)\s*=\s*(['"])\s*(javascript:|vbscript:)[^'"]*\2/gi, '');

      const blob = new Blob([cleanedSvg], { type: 'image/svg+xml;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        try {
          const naturalW = img.naturalWidth || 320;
          const naturalH = img.naturalHeight || 120;
          const maxDim = 480;
          const scale = Math.min(2, maxDim / Math.max(naturalW, naturalH, 1));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(naturalW * scale));
          canvas.height = Math.max(1, Math.round(naturalH * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Could not initialize image canvas for SVG conversion.'));
            return;
          }
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const pngDataUrl = canvas.toDataURL('image/png');
          resolve(pngDataUrl);
        } catch {
          reject(new Error('Failed to convert SVG logo to PNG.'));
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(blobUrl);
        reject(new Error('Invalid or unreadable SVG logo file.'));
      };
      img.src = blobUrl;
    };
    reader.readAsText(file);
  });
}

function buildFirmTemplateHtml(displayName: string, email: string): string {
  const safeName = (displayName || 'Managing Chambers').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeEmail = (email || 'info@mkadvocates.ug').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return [
    `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 13px; color: #1e293b; line-height: 1.5;">`,
    `  <p style="margin: 0 0 6px 0;">Kind regards,</p>`,
    `  <p style="margin: 0; font-weight: 600; color: #0f172a;">${safeName}</p>`,
    `  <p style="margin: 0; color: #475569;">M/S Muhumuza, Kiiza &amp; Co. Advocates</p>`,
    `  <hr style="border: none; border-top: 1px solid #cbd5e1; margin: 8px 0;" />`,
    `  <p style="margin: 0; font-size: 12px; color: #64748b;">Email: <a href="mailto:${safeEmail}" style="color: #0070F2; text-decoration: none;">${safeEmail}</a> &nbsp;·&nbsp; Kampala, Uganda</p>`,
    `  <p style="margin: 6px 0 0 0; font-size: 11px; color: #94a3b8;">CONFIDENTIALITY NOTICE: This email and any attachments are privileged and intended solely for the addressee.</p>`,
    `</div>`,
  ].join('\n');
}

interface ToggleSwitchRowProps {
  title: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}

const ToggleSwitchRow: React.FC<ToggleSwitchRowProps> = ({
  title,
  description,
  checked,
  onChange,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className="w-full min-h-[52px] flex items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
  >
    <div className="min-w-0">
      <p className="text-xs font-medium text-slate-800 dark:text-slate-100">{title}</p>
      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
        {description}
      </p>
    </div>
    <span
      aria-hidden="true"
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
        checked ? 'bg-[#0070F2]' : 'bg-slate-300 dark:bg-slate-700'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </span>
  </button>
);

export const MailSettingsDrawer: React.FC<MailSettingsDrawerProps> = ({
  isOpen,
  initialTab = 'signature',
  accounts,
  activeAccountId,
  storageStatus,
  bootstrappingStorage = false,
  onBootstrapStorage,
  onStorageStatusChange,
  onClose,
  onAccountsUpdated,
  onNotify,
}) => {
  const [tab, setTab] = useState<MailSettingsTab>(initialTab);

  // E-Signature tab state
  const [sigAccountId, setSigAccountId] = useState<string>('');
  const [sigDisplayName, setSigDisplayName] = useState<string>('');
  const [sigHtml, setSigHtml] = useState<string>('');
  const [sigComposeEnabled, setSigComposeEnabled] = useState<boolean>(true);
  const [sigReplyEnabled, setSigReplyEnabled] = useState<boolean>(true);
  const [sigIsDefault, setSigIsDefault] = useState<boolean>(false);
  const [editorMode, setEditorMode] = useState<'visual' | 'html'>('visual');
  const [showLinkInput, setShowLinkInput] = useState<boolean>(false);
  const [linkUrl, setLinkUrl] = useState<string>('https://');
  const [linkText, setLinkText] = useState<string>('');
  const [savingSignature, setSavingSignature] = useState<boolean>(false);
  const [drawerNotice, setDrawerNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // cPanel Account form tab state
  const [accountForm, setAccountForm] = useState<AccountFormState>(EMPTY_ACCOUNT_FORM);
  const [savingAccount, setSavingAccount] = useState<boolean>(false);
  const [testingAccount, setTestingAccount] = useState<boolean>(false);
  const [deletingAccount, setDeletingAccount] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<{
    imap: { ok: boolean; error?: string };
    smtp: { ok: boolean; error?: string };
  } | null>(null);

  const [uploadingLogo, setUploadingLogo] = useState<boolean>(false);
  const [copiedSchema, setCopiedSchema] = useState<boolean>(false);
  const [showSchemaPreview, setShowSchemaPreview] = useState<boolean>(false);
  const visualEditorRef = useRef<HTMLDivElement | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  const handleCopySchemaJson = async () => {
    const schema = storageStatus?.schemaImportJson;
    if (!schema || schema.length === 0) return;
    try {
      const text = JSON.stringify(schema, null, 2);
      await navigator.clipboard.writeText(text);
      setCopiedSchema(true);
      onNotify({
        type: 'success',
        text: 'Copied PocketBase collection schema JSON. Paste it in PocketBase Admin → Settings → Import collections.',
      });
      window.setTimeout(() => setCopiedSchema(false), 2500);
    } catch {
      setShowSchemaPreview(true);
      setDrawerNotice({
        type: 'error',
        text: 'Clipboard access blocked. Expand the schema JSON below and copy it manually.',
      });
    }
  };

  const isDark =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

  const syncAccountToSignatureForm = (acc: MailAccount | undefined) => {
    if (!acc) {
      setSigAccountId('');
      setSigDisplayName('');
      setSigHtml('');
      setSigComposeEnabled(true);
      setSigReplyEnabled(true);
      setSigIsDefault(false);
      return;
    }
    setSigAccountId(acc.id);
    setSigDisplayName(acc.display_name || '');
    setSigHtml(acc.signature_html || '');
    setSigComposeEnabled(acc.signature_enabled_compose !== false);
    setSigReplyEnabled(acc.signature_enabled_reply_forward !== false);
    setSigIsDefault(Boolean(acc.is_default_account));
  };

  const syncAccountToAccountForm = (acc: MailAccount | undefined) => {
    if (!acc) {
      setAccountForm(EMPTY_ACCOUNT_FORM);
      return;
    }
    setAccountForm({
      id: acc.id,
      display_name: acc.display_name || '',
      email_address: acc.email_address || '',
      username: acc.username || acc.email_address || '',
      password: '',
      imap_host: acc.imap_host || 'mail.mkadvocates.ug',
      imap_port: acc.imap_port || 993,
      imap_secure: acc.imap_secure !== false,
      smtp_host: acc.smtp_host || acc.imap_host || 'mail.mkadvocates.ug',
      smtp_port: acc.smtp_port || 465,
      smtp_secure: acc.smtp_secure !== false,
      sync_window_days: acc.sync_window_days || 90,
      is_default_account: Boolean(acc.is_default_account),
    });
  };

  useEffect(() => {
    if (!isOpen) return;
    setDrawerNotice(null);
    setTestResult(null);
    setShowLinkInput(false);
    setTab(accounts.length === 0 ? 'accounts' : initialTab);

    const preferred =
      accounts.find((a) => a.id === activeAccountId) ||
      accounts.find((a) => a.is_default_account) ||
      accounts[0];
    syncAccountToSignatureForm(preferred);
    syncAccountToAccountForm(preferred);

    if (preferred?.id) {
      void MailService.getSettings(preferred.id)
        .then((res) => {
          const fresh = res.accounts.find((a) => a.id === preferred.id) || res.accounts[0];
          if (fresh) {
            syncAccountToSignatureForm(fresh);
            if (visualEditorRef.current) {
              visualEditorRef.current.innerHTML = sanitizeSignatureHtmlClient(
                fresh.signature_html || ''
              );
            }
          }
        })
        .catch(() => null);
    }
  }, [isOpen, initialTab, activeAccountId, accounts]);

  // Keep contentEditable visual surface hydrated when switching account or editor mode
  useEffect(() => {
    if (!isOpen || tab !== 'signature' || editorMode !== 'visual') return;
    const el = visualEditorRef.current;
    if (!el) return;
    const safe = sanitizeSignatureHtmlClient(sigHtml);
    if (el.innerHTML !== safe) {
      el.innerHTML = safe;
    }
  }, [isOpen, tab, editorMode, sigAccountId]);

  if (!isOpen) return null;

  const selectedSigAccount = accounts.find((a) => a.id === sigAccountId) || accounts[0] || null;

  const handleSelectSignatureAccount = (nextId: string) => {
    const found = accounts.find((a) => a.id === nextId);
    setDrawerNotice(null);
    syncAccountToSignatureForm(found);
    if (visualEditorRef.current && found) {
      visualEditorRef.current.innerHTML = sanitizeSignatureHtmlClient(found.signature_html || '');
    }
  };

  const applyVisualCommand = (command: string, value?: string) => {
    if (editorMode !== 'visual' || !visualEditorRef.current) return;
    visualEditorRef.current.focus();
    try {
      document.execCommand(command, false, value);
      const updated = sanitizeSignatureHtmlClient(visualEditorRef.current.innerHTML);
      setSigHtml(updated);
    } catch {
      // fallback ignored
    }
  };

  const insertSignatureSnippet = (snippetHtml: string, preferTopIfUnfocused = false) => {
    if (editorMode === 'visual' && visualEditorRef.current) {
      const el = visualEditorRef.current;
      const selection = window.getSelection();
      const selectionInside =
        selection &&
        selection.rangeCount > 0 &&
        el.contains(selection.getRangeAt(0).commonAncestorContainer);

      if (selectionInside) {
        el.focus();
        try {
          document.execCommand('insertHTML', false, snippetHtml);
          const cleaned = sanitizeSignatureHtmlClient(el.innerHTML);
          setSigHtml(cleaned);
          return;
        } catch {
          // fall through to manual append/prepend
        }
      }

      const current = sanitizeSignatureHtmlClient(el.innerHTML || sigHtml);
      const next = preferTopIfUnfocused
        ? `${snippetHtml}\n${current}`
        : `${current}\n${snippetHtml}`;
      const cleaned = sanitizeSignatureHtmlClient(next);
      el.innerHTML = cleaned;
      setSigHtml(cleaned);
      return;
    }

    setSigHtml((prev) =>
      sanitizeSignatureHtmlClient(
        preferTopIfUnfocused ? `${snippetHtml}\n${prev}` : `${prev}\n${snippetHtml}`
      )
    );
  };

  const handleLogoFileSelected = async (file: File | null) => {
    if (!file) return;
    setDrawerNotice(null);

    if (file.size > MAX_SIGNATURE_LOGO_BYTES) {
      setDrawerNotice({
        type: 'error',
        text: `Logo must be 500 KB or smaller (selected file is ${formatBytesCompact(file.size)}).`,
      });
      if (logoInputRef.current) logoInputRef.current.value = '';
      return;
    }

    const lowerName = file.name.toLowerCase();
    const mime = (file.type || '').toLowerCase();
    const isSvg = mime === 'image/svg+xml' || lowerName.endsWith('.svg');
    const isAllowedRaster =
      ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(mime) ||
      /\.(png|jpe?g|webp)$/i.test(lowerName);

    if (!isSvg && !isAllowedRaster) {
      setDrawerNotice({
        type: 'error',
        text: 'Unsupported logo format. Upload a PNG, JPG, SVG, or WebP image (max 500 KB).',
      });
      if (logoInputRef.current) logoInputRef.current.value = '';
      return;
    }

    setUploadingLogo(true);
    try {
      let dataUrl = isSvg
        ? await rasterizeSvgFileToPngDataUrl(file)
        : await readFileAsDataUrl(file);

      if (/^data:image\/jpg;base64,/i.test(dataUrl)) {
        dataUrl = dataUrl.replace(/^data:image\/jpg;base64,/i, 'data:image/jpeg;base64,');
      }

      if (!/^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(dataUrl)) {
        throw new Error('Selected file could not be encoded as a valid signature image.');
      }

      const safeAlt = (
        file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() ||
        sigDisplayName ||
        'Firm logo'
      )
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

      const logoBlock = `<p style="margin: 0 0 8px 0;"><img src="${dataUrl}" alt="${safeAlt}" style="max-height: 64px; max-width: 240px; width: auto; height: auto; display: block;" /></p>`;
      insertSignatureSnippet(logoBlock, true);
      setDrawerNotice({
        type: 'success',
        text: `Logo "${file.name}" inserted into signature. Click Save E-Signature to apply across Compose.`,
      });
    } catch (err: any) {
      setDrawerNotice({
        type: 'error',
        text: err?.message || 'Failed to upload signature logo.',
      });
    } finally {
      setUploadingLogo(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  };

  const handleInsertLink = () => {
    const cleanUrl = linkUrl.trim();
    if (!cleanUrl || !/^(https?:\/\/|mailto:)/i.test(cleanUrl)) {
      setDrawerNotice({
        type: 'error',
        text: 'Link URL must start with https://, http://, or mailto:.',
      });
      return;
    }
    const safeHref = cleanUrl.replace(/"/g, '&quot;');
    const safeLabel = (linkText.trim() || cleanUrl).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const anchorHtml = `<a href="${safeHref}" style="color: #0070F2;">${safeLabel}</a>`;
    insertSignatureSnippet(anchorHtml, false);
    setShowLinkInput(false);
    setLinkUrl('https://');
    setLinkText('');
  };

  const handleInsertDivider = () => {
    const dividerHtml = '<hr style="border: none; border-top: 1px solid #cbd5e1; margin: 8px 0;" />';
    insertSignatureSnippet(dividerHtml, false);
  };

  const handleApplyFirmTemplate = () => {
    const tpl = buildFirmTemplateHtml(
      sigDisplayName || selectedSigAccount?.display_name || 'Super Admin',
      selectedSigAccount?.email_address || 'info@mkadvocates.ug'
    );
    setSigHtml(tpl);
    if (visualEditorRef.current) {
      visualEditorRef.current.innerHTML = sanitizeSignatureHtmlClient(tpl);
    }
    setDrawerNotice(null);
  };

  const handleSaveSignature = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sigAccountId) {
      setDrawerNotice({ type: 'error', text: 'Connect a cPanel mailbox first before saving a signature.' });
      return;
    }
    setSavingSignature(true);
    setDrawerNotice(null);
    try {
      const cleanedHtml = sanitizeSignatureHtmlClient(sigHtml);
      const res = await MailService.saveSettings({
        accountId: sigAccountId,
        display_name: sigDisplayName.trim() || undefined,
        signature_html: cleanedHtml,
        signature_text: htmlToPlainText(cleanedHtml),
        signature_enabled_compose: sigComposeEnabled,
        signature_enabled_reply_forward: sigReplyEnabled,
        is_default_account: sigIsDefault,
      });
      onAccountsUpdated(res.accounts, res.account.id);
      setDrawerNotice({
        type: 'success',
        text: `Saved e-signature & preferences for ${res.account.email_address}.`,
      });
      onNotify({
        type: 'success',
        text: `Updated mail signature for ${res.account.email_address}.`,
      });
    } catch (err: any) {
      setDrawerNotice({ type: 'error', text: err?.message || 'Failed to save signature settings.' });
    } finally {
      setSavingSignature(false);
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAccount(true);
    setTestResult(null);
    setDrawerNotice(null);
    try {
      const savedRes = await MailService.saveAccountWithMeta({
        id: accountForm.id,
        display_name: accountForm.display_name.trim() || accountForm.email_address.trim(),
        email_address: accountForm.email_address.trim(),
        username: accountForm.username.trim() || accountForm.email_address.trim(),
        password: accountForm.password || undefined,
        imap_host: accountForm.imap_host.trim(),
        imap_port: Number(accountForm.imap_port) || 993,
        imap_secure: accountForm.imap_secure,
        smtp_host: accountForm.smtp_host.trim() || accountForm.imap_host.trim(),
        smtp_port: Number(accountForm.smtp_port) || 465,
        smtp_secure: accountForm.smtp_secure,
        sync_window_days: Number(accountForm.sync_window_days) || 90,
        is_default_account: accountForm.is_default_account,
      });
      const saved = savedRes.account;
      const listRes = await MailService.listAccountsWithMeta();
      if (listRes.storage) {
        onStorageStatusChange?.(listRes.storage);
      } else if (savedRes.storage) {
        onStorageStatusChange?.(savedRes.storage);
      }
      onAccountsUpdated(listRes.accounts, saved.id);
      setAccountForm((prev) => ({ ...prev, id: saved.id, password: '' }));
      setDrawerNotice({
        type: 'success',
        text: `Saved cPanel mailbox ${saved.email_address} in PocketBase. Password encrypted server-side.`,
      });
      onNotify({
        type: 'success',
        text: `Connected cPanel mailbox ${saved.email_address} in PocketBase.`,
      });
    } catch (err: any) {
      if (err?.storage) {
        onStorageStatusChange?.(err.storage as MailStorageStatus);
      }
      setDrawerNotice({ type: 'error', text: err?.message || 'Failed to save cPanel mailbox.' });
    } finally {
      setSavingAccount(false);
    }
  };

  const handleTestAccount = async () => {
    if (!accountForm.id) {
      setDrawerNotice({ type: 'error', text: 'Save the mailbox first, then test IMAP & SMTP.' });
      return;
    }
    setTestingAccount(true);
    setTestResult(null);
    setDrawerNotice(null);
    try {
      const res = await MailService.testAccount(accountForm.id);
      setTestResult({ imap: res.imap, smtp: res.smtp });
    } catch (err: any) {
      setDrawerNotice({ type: 'error', text: err?.message || 'Connection test failed.' });
    } finally {
      setTestingAccount(false);
    }
  };

  const handleDeleteAccount = async (id: string) => {
    setDeletingAccount(true);
    setDrawerNotice(null);
    try {
      await MailService.deleteAccount(id);
      const refreshed = await MailService.listAccounts();
      onAccountsUpdated(refreshed, refreshed[0]?.id || '');
      if (refreshed[0]) {
        syncAccountToAccountForm(refreshed[0]);
        syncAccountToSignatureForm(refreshed[0]);
      } else {
        setAccountForm(EMPTY_ACCOUNT_FORM);
        syncAccountToSignatureForm(undefined);
      }
      onNotify({ type: 'success', text: 'cPanel mailbox disconnected.' });
    } catch (err: any) {
      setDrawerNotice({ type: 'error', text: err?.message || 'Failed to disconnect mailbox.' });
    } finally {
      setDeletingAccount(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Mail Settings and E-Signature"
    >
      <div className="w-full sm:max-w-2xl h-[100dvh] sm:h-full bg-white dark:bg-slate-900 border-l-0 sm:border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Drawer Header */}
        <div className="px-4 sm:px-5 py-3 sm:py-4 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              Mail Settings &amp; E-Signature
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate sm:whitespace-normal">
              Per-mailbox signatures, sending preferences, and cPanel IMAP / SMTP connections.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:p-1.5 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            aria-label="Close mail settings"
          >
            <X className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>
        </div>

        {/* Segmented Tab Switch */}
        <div className="px-4 sm:px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 shrink-0">
          <div className="grid grid-cols-2 w-full sm:w-auto sm:inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => {
                setTab('signature');
                setDrawerNotice(null);
              }}
              className={`min-h-[40px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === 'signature'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <PenLine className="w-3.5 h-3.5" />
              <span>E-Signature</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('accounts');
                setDrawerNotice(null);
              }}
              className={`min-h-[40px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === 'accounts'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Server className="w-3.5 h-3.5" />
              <span>cPanel ({accounts.length})</span>
            </button>
          </div>

          <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-[#0070F2]" />
            <span>Passwords never leave server</span>
          </span>
        </div>

        {/* Inline Notice */}
        {drawerNotice && (
          <div
            className={`px-4 sm:px-5 py-2.5 border-b text-xs flex items-center justify-between gap-2 shrink-0 ${
              drawerNotice.type === 'error'
                ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300'
                : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {drawerNotice.type === 'error' ? (
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="break-words">{drawerNotice.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setDrawerNotice(null)}
              className="p-1 hover:opacity-75 cursor-pointer shrink-0"
              aria-label="Dismiss notice"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 sm:py-5">
          {tab === 'signature' ? (
            accounts.length === 0 ? (
              <div className="py-12 text-center space-y-3">
                <PenLine className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  Connect a cPanel Mailbox First
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                  Add your cPanel IMAP/SMTP account to configure per-mailbox HTML signatures and default auto-insert preferences.
                </p>
                <button
                  type="button"
                  onClick={() => setTab('accounts')}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add cPanel Mailbox</span>
                </button>
              </div>
            ) : (
              <form id="mail-signature-form" onSubmit={handleSaveSignature} className="space-y-5 pb-2">
                {/* Per-Account Selector (Stacked on mobile) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="sig-account-select"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Mailbox Account
                    </label>
                    <select
                      id="sig-account-select"
                      value={sigAccountId}
                      onChange={(e) => handleSelectSignatureAccount(e.target.value)}
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 text-sm sm:text-xs rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    >
                      {accounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.email_address}
                          {acc.is_default_account ? ' (Default)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="sig-display-name"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Sender Display Name
                    </label>
                    <input
                      id="sig-display-name"
                      type="text"
                      value={sigDisplayName}
                      onChange={(e) => setSigDisplayName(e.target.value)}
                      placeholder="e.g. MK Advocates Chambers"
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 text-sm sm:text-xs rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                  </div>
                </div>

                {/* Behavior Toggle Switches */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden">
                  <ToggleSwitchRow
                    title="Insert automatically on new emails"
                    description="Pre-populates this signature whenever you compose a new message from this mailbox."
                    checked={sigComposeEnabled}
                    onChange={setSigComposeEnabled}
                  />
                  <ToggleSwitchRow
                    title="Insert automatically on replies & forwards"
                    description="Appends this signature above quoted correspondence when replying or forwarding."
                    checked={sigReplyEnabled}
                    onChange={setSigReplyEnabled}
                  />
                  <ToggleSwitchRow
                    title="Set as default sending mailbox"
                    description="Pre-selects this cPanel account whenever you open a new composer."
                    checked={sigIsDefault}
                    onChange={setSigIsDefault}
                  />
                </div>

                {/* Stacked Rich-Text / HTML Editor */}
                <div className="space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      E-Signature Editor
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleApplyFirmTemplate}
                        className="min-h-[38px] sm:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs sm:text-[11px] font-medium text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-[#0070F2]" />
                        <span>Firm Template</span>
                      </button>

                      <div className="inline-flex items-center p-0.5 rounded-md bg-slate-100 dark:bg-slate-800">
                        <button
                          type="button"
                          onClick={() => setEditorMode('visual')}
                          className={`min-h-[34px] sm:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs sm:text-[11px] font-medium cursor-pointer ${
                            editorMode === 'visual'
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          <Eye className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                          <span>Visual</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditorMode('html')}
                          className={`min-h-[34px] sm:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs sm:text-[11px] font-medium cursor-pointer ${
                            editorMode === 'html'
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          <Code2 className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                          <span>HTML</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Formatting Toolbar + Surface */}
                  <div className="rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-950">
                    <div className="px-2 py-1.5 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        disabled={editorMode !== 'visual'}
                        onClick={() => applyVisualCommand('bold')}
                        className="min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 sm:p-1.5 inline-flex items-center justify-center rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-700 dark:text-slate-200 cursor-pointer"
                        title="Bold"
                        aria-label="Bold"
                      >
                        <Bold className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={editorMode !== 'visual'}
                        onClick={() => applyVisualCommand('italic')}
                        className="min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 sm:p-1.5 inline-flex items-center justify-center rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-700 dark:text-slate-200 cursor-pointer"
                        title="Italic"
                        aria-label="Italic"
                      >
                        <Italic className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={editorMode !== 'visual'}
                        onClick={() => applyVisualCommand('underline')}
                        className="min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 sm:p-1.5 inline-flex items-center justify-center rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-700 dark:text-slate-200 cursor-pointer"
                        title="Underline"
                        aria-label="Underline"
                      >
                        <Underline className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                      </button>
                      <span className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-0.5" aria-hidden="true" />
                      <button
                        type="button"
                        onClick={() => setShowLinkInput((v) => !v)}
                        className={`min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 sm:p-1.5 inline-flex items-center justify-center rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer ${
                          showLinkInput ? 'bg-blue-50 dark:bg-blue-950/40 text-[#0070F2]' : ''
                        }`}
                        title="Insert link"
                        aria-label="Insert link"
                      >
                        <Link2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={handleInsertDivider}
                        className="min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 sm:p-1.5 inline-flex items-center justify-center rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
                        title="Insert horizontal divider"
                        aria-label="Insert horizontal divider"
                      >
                        <Minus className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                      </button>
                      <span className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-0.5" aria-hidden="true" />
                      <input
                        ref={logoInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg"
                        className="hidden"
                        onChange={(e) => void handleLogoFileSelected(e.target.files?.[0] || null)}
                        aria-label="Upload signature logo image"
                      />
                      <button
                        type="button"
                        disabled={uploadingLogo}
                        onClick={() => logoInputRef.current?.click()}
                        className="min-h-[40px] sm:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 sm:py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-xs sm:text-[11px] font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        title="Upload firm logo (PNG, JPG, SVG, or WebP, max 500 KB)"
                      >
                        {uploadingLogo ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0070F2]" />
                        ) : (
                          <ImagePlus className="w-3.5 h-3.5 text-[#0070F2]" />
                        )}
                        <span>{uploadingLogo ? 'Uploading...' : 'Upload Logo'}</span>
                      </button>
                      <div className="flex-1" />
                      <button
                        type="button"
                        onClick={() => {
                          setSigHtml('');
                          if (visualEditorRef.current) visualEditorRef.current.innerHTML = '';
                        }}
                        className="min-h-[36px] sm:min-h-0 text-xs sm:text-[11px] font-medium text-slate-500 hover:text-rose-600 px-2 py-1 rounded cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>

                    {showLinkInput && (
                      <div className="px-3 py-2.5 bg-slate-50/70 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <input
                          type="text"
                          value={linkText}
                          onChange={(e) => setLinkText(e.target.value)}
                          placeholder="Display text"
                          className="flex-1 min-h-[40px] sm:min-h-0 px-2.5 py-1.5 text-sm sm:text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                        />
                        <input
                          type="text"
                          value={linkUrl}
                          onChange={(e) => setLinkUrl(e.target.value)}
                          placeholder="https://mkadvocates.ug or mailto:..."
                          className="flex-1 min-h-[40px] sm:min-h-0 px-2.5 py-1.5 text-sm sm:text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                        />
                        <button
                          type="button"
                          onClick={handleInsertLink}
                          className="min-h-[40px] sm:min-h-0 px-3 py-1.5 rounded bg-[#0070F2] text-white text-xs font-medium hover:bg-[#0057D2] cursor-pointer"
                        >
                          Insert
                        </button>
                      </div>
                    )}

                    {editorMode === 'visual' ? (
                      <div
                        ref={visualEditorRef}
                        contentEditable
                        suppressContentEditableWarning
                        onInput={(e) => {
                          const raw = (e.currentTarget as HTMLDivElement).innerHTML;
                          setSigHtml(sanitizeSignatureHtmlClient(raw));
                        }}
                        className="min-h-[160px] max-h-[260px] overflow-y-auto p-3.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none break-words [&_img]:max-w-full [&_img]:h-auto"
                        aria-label="Rich-text e-signature editor"
                      />
                    ) : (
                      <textarea
                        value={sigHtml}
                        onChange={(e) => setSigHtml(e.target.value)}
                        rows={7}
                        placeholder="<p><strong>Name</strong><br/>M/S Muhumuza, Kiiza &amp; Co. Advocates</p>"
                        className="w-full p-3.5 text-xs font-mono bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none resize-y min-h-[160px]"
                        aria-label="HTML e-signature source"
                      />
                    )}
                    <div className="px-3 py-1.5 bg-slate-50/70 dark:bg-slate-900/70 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                      Supports PNG, JPG, SVG, or WebP logos up to 500 KB, as well as HTTPS image URLs.
                    </div>
                  </div>
                </div>

                {/* Scrollable Sandboxed Live Preview */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800 dark:text-slate-100">
                      Live Preview
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Scrollable sandboxed view
                    </span>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 overflow-auto max-h-[220px]">
                    {sigHtml.trim() ? (
                      <iframe
                        title="E-signature live preview"
                        sandbox="allow-popups allow-popups-to-escape-sandbox"
                        srcDoc={buildSandboxedEmailDocument(sigHtml, isDark)}
                        className="w-full min-h-[160px] border-0 bg-transparent"
                      />
                    ) : (
                      <p className="text-xs text-slate-400 py-6 text-center">
                        Your formatted signature preview will appear here.
                      </p>
                    )}
                  </div>
                </div>
              </form>
            )
          ) : (
            /* cPanel Accounts Tab */
            <div className="space-y-5 pb-2">
              {/* PocketBase Persistence & Provisioning Diagnostics Card */}
              {storageStatus && (() => {
                const isFullyReady =
                  storageStatus.backend === 'pocketbase' && !storageStatus.hasSchemaDrift;
                const needsAttention = !isFullyReady || !storageStatus.hasStableEncryptionKey;
                const missingAccFields = storageStatus.missingFields?.mail_accounts || [];
                const missingMsgFields = storageStatus.missingFields?.email_messages || [];
                const hasSchemaJson =
                  Array.isArray(storageStatus.schemaImportJson) &&
                  storageStatus.schemaImportJson.length > 0;
                const schemaJsonText = hasSchemaJson
                  ? JSON.stringify(storageStatus.schemaImportJson, null, 2)
                  : '';

                return (
                  <div
                    className={`rounded-lg border p-3.5 text-xs space-y-2.5 ${
                      needsAttention
                        ? 'bg-amber-50/85 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/70 text-amber-950 dark:text-amber-100'
                        : 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0 font-semibold">
                        <Database className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">
                          {isFullyReady
                            ? 'PocketBase Mail Collections Ready'
                            : storageStatus.missingCollections.length > 0
                              ? 'PocketBase Collections Missing'
                              : storageStatus.hasSchemaDrift
                                ? 'PocketBase Schema Update Needed'
                                : 'PocketBase Storage Diagnostics'}
                        </span>
                      </div>
                      <a
                        href={storageStatus.pocketbaseAdminUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium underline hover:opacity-80 shrink-0"
                      >
                        <span>PocketBase Admin</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>

                    <p className="text-[11px] leading-relaxed opacity-90">
                      {storageStatus.message}
                    </p>

                    {/* Collection-level & exact missing-field breakdown */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] pt-0.5">
                      <div className="rounded-md border border-black/10 dark:border-white/10 bg-white/60 dark:bg-slate-950/40 px-2.5 py-2 space-y-0.5">
                        <div className="flex items-center justify-between gap-2 font-medium">
                          <span className="font-mono">mail_accounts</span>
                          <span>
                            {storageStatus.mailAccountsReady
                              ? missingAccFields.length === 0
                                ? 'Ready'
                                : `${missingAccFields.length} missing`
                              : 'Missing'}
                          </span>
                        </div>
                        {missingAccFields.length > 0 && (
                          <p className="text-[10px] leading-snug opacity-85 break-words font-mono">
                            {missingAccFields.join(', ')}
                          </p>
                        )}
                      </div>
                      <div className="rounded-md border border-black/10 dark:border-white/10 bg-white/60 dark:bg-slate-950/40 px-2.5 py-2 space-y-0.5">
                        <div className="flex items-center justify-between gap-2 font-medium">
                          <span className="font-mono">email_messages</span>
                          <span>
                            {storageStatus.emailMessagesReady
                              ? missingMsgFields.length === 0
                                ? 'Ready'
                                : `${missingMsgFields.length} missing`
                              : 'Missing'}
                          </span>
                        </div>
                        {missingMsgFields.length > 0 && (
                          <p className="text-[10px] leading-snug opacity-85 break-words font-mono">
                            {missingMsgFields.join(', ')}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Superuser auth guidance when auto-create cannot authenticate */}
                    {storageStatus.superuserAuthStatus !== 'authenticated' && (
                      <div className="rounded-md border border-amber-300/70 dark:border-amber-800/70 bg-amber-100/60 dark:bg-amber-950/50 px-2.5 py-2 text-[11px] leading-relaxed">
                        <span className="font-semibold">
                          {storageStatus.superuserAuthStatus === 'env_missing'
                            ? 'Superuser env vars not set: '
                            : 'Superuser auth failed: '}
                        </span>
                        <span>
                          {storageStatus.superuserError ||
                            'Configure POCKETBASE_ADMIN_EMAIL and POCKETBASE_ADMIN_PASSWORD on the server for automatic provisioning, or import the schema JSON below in PocketBase Admin.'}
                        </span>
                      </div>
                    )}

                    {/* Action Row: Provision + Copy Schema JSON + Preview Toggle */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {onBootstrapStorage && (
                        <button
                          type="button"
                          onClick={() => void onBootstrapStorage()}
                          disabled={bootstrappingStorage}
                          className={`min-h-[38px] sm:min-h-[32px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] font-semibold cursor-pointer disabled:opacity-60 transition-colors ${
                            isFullyReady
                              ? 'border border-emerald-300 dark:border-emerald-800 bg-white/80 dark:bg-slate-900 text-emerald-900 dark:text-emerald-200 hover:bg-white dark:hover:bg-slate-800'
                              : 'bg-amber-700 hover:bg-amber-800 text-white'
                          }`}
                        >
                          {bootstrappingStorage ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3 h-3" />
                          )}
                          <span>
                            {bootstrappingStorage
                              ? 'Provisioning...'
                              : isFullyReady
                                ? 'Re-check & Sync Schema'
                                : 'Provision Collections'}
                          </span>
                        </button>
                      )}

                      {hasSchemaJson && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleCopySchemaJson()}
                            className="min-h-[38px] sm:min-h-[32px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300/80 dark:border-slate-700 bg-white/90 dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-white dark:hover:bg-slate-800 text-[11px] font-medium cursor-pointer"
                          >
                            {copiedSchema ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            <span>{copiedSchema ? 'Schema Copied' : 'Copy Schema JSON'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowSchemaPreview((p) => !p)}
                            className="min-h-[38px] sm:min-h-[32px] inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-[11px] font-medium underline hover:opacity-80 cursor-pointer"
                          >
                            {showSchemaPreview ? (
                              <ChevronUp className="w-3 h-3" />
                            ) : (
                              <ChevronDown className="w-3 h-3" />
                            )}
                            <span>{showSchemaPreview ? 'Hide JSON' : 'View JSON'}</span>
                          </button>
                        </>
                      )}
                    </div>

                    {showSchemaPreview && hasSchemaJson && (
                      <div className="space-y-1.5 pt-1">
                        <p className="text-[11px] opacity-85">
                          In PocketBase Admin, open <strong>Settings → Import collections</strong>, paste this JSON, review, and click <strong>Load from JSON</strong> → <strong>Confirm and import</strong>.
                        </p>
                        <textarea
                          readOnly
                          value={schemaJsonText}
                          onFocus={(e) => e.currentTarget.select()}
                          rows={8}
                          aria-label="PocketBase mail collection import schema JSON"
                          className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 p-2.5 font-mono text-[10px] leading-snug text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                        />
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Re-enter Password Notice when existing account cannot decrypt with current server key */}
              {accountForm.id &&
                accounts.find((a) => a.id === accountForm.id)?.needs_password_reentry && (
                  <div className="rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                    <KeyRound className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-semibold">Re-enter cPanel Mailbox Password</p>
                      <p className="text-[11px] leading-relaxed opacity-90">
                        Your account settings and synced emails are preserved in PocketBase, but the saved password needs to be re-encrypted with the current server key. Enter the password below and click Save Mailbox.
                      </p>
                    </div>
                  </div>
                )}

              {/* Connected Accounts Selector */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  {accounts.map((acc) => {
                    const isSelected = accountForm.id === acc.id;
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => {
                          syncAccountToAccountForm(acc);
                          setTestResult(null);
                          setDrawerNotice(null);
                        }}
                        className={`min-h-[40px] sm:min-h-0 max-w-full inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-[#0070F2] bg-blue-50 dark:bg-blue-950/40 text-[#0057D2] dark:text-blue-300'
                            : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {acc.is_default_account && (
                          <Star className="w-3 h-3 text-amber-500 fill-amber-400 shrink-0" />
                        )}
                        <span className="truncate">{acc.email_address}</span>
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAccountForm({ ...EMPTY_ACCOUNT_FORM, is_default_account: accounts.length === 0 });
                    setTestResult(null);
                    setDrawerNotice(null);
                  }}
                  className="min-h-[40px] sm:min-h-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-xs font-medium text-[#0070F2] dark:text-blue-400 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Mailbox</span>
                </button>
              </div>

              <form id="mail-account-form" onSubmit={handleSaveAccount} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Display Name
                    </label>
                    <input
                      type="text"
                      value={accountForm.display_name}
                      onChange={(e) => setAccountForm((p) => ({ ...p, display_name: e.target.value }))}
                      placeholder="e.g. MK Advocates Chambers"
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 text-sm sm:text-xs rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      cPanel Email Address *
                    </label>
                    <input
                      type="email"
                      required
                      value={accountForm.email_address}
                      onChange={(e) =>
                        setAccountForm((p) => ({
                          ...p,
                          email_address: e.target.value,
                          username: p.username || e.target.value,
                        }))
                      }
                      placeholder="info@mkadvocates.ug"
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 text-sm sm:text-xs rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Login Username *
                    </label>
                    <input
                      type="text"
                      required
                      value={accountForm.username}
                      onChange={(e) => setAccountForm((p) => ({ ...p, username: e.target.value }))}
                      placeholder="info@mkadvocates.ug"
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 text-sm sm:text-xs rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Mailbox Password {accountForm.id ? '(blank keeps saved)' : '*'}
                    </label>
                    <input
                      type="password"
                      required={!accountForm.id}
                      value={accountForm.password}
                      onChange={(e) => setAccountForm((p) => ({ ...p, password: e.target.value }))}
                      placeholder={accountForm.id ? '•••••••• (encrypted on server)' : 'Enter cPanel email password'}
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 text-sm sm:text-xs rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                  </div>
                </div>

                {/* IMAP / SMTP */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="space-y-2.5">
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Incoming Mail (IMAP)
                    </p>
                    <input
                      type="text"
                      required
                      value={accountForm.imap_host}
                      onChange={(e) => setAccountForm((p) => ({ ...p, imap_host: e.target.value }))}
                      placeholder="mail.mkadvocates.ug"
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 text-sm sm:text-xs rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                    <div className="flex items-center gap-3">
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={accountForm.imap_port}
                        onChange={(e) =>
                          setAccountForm((p) => ({ ...p, imap_port: Number(e.target.value) || 993 }))
                        }
                        className="w-24 min-h-[44px] sm:min-h-0 px-3 py-1.5 text-sm sm:text-xs tabular-nums rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                        aria-label="IMAP port"
                      />
                      <label className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={accountForm.imap_secure}
                          onChange={(e) => setAccountForm((p) => ({ ...p, imap_secure: e.target.checked }))}
                          className="w-4 h-4 accent-[#0070F2]"
                        />
                        <span>SSL / TLS</span>
                      </label>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Outgoing Mail (SMTP)
                    </p>
                    <input
                      type="text"
                      required
                      value={accountForm.smtp_host}
                      onChange={(e) => setAccountForm((p) => ({ ...p, smtp_host: e.target.value }))}
                      placeholder="mail.mkadvocates.ug"
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 text-sm sm:text-xs rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                    <div className="flex items-center gap-3">
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={accountForm.smtp_port}
                        onChange={(e) =>
                          setAccountForm((p) => ({ ...p, smtp_port: Number(e.target.value) || 465 }))
                        }
                        className="w-24 min-h-[44px] sm:min-h-0 px-3 py-1.5 text-sm sm:text-xs tabular-nums rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                        aria-label="SMTP port"
                      />
                      <label className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={accountForm.smtp_secure}
                          onChange={(e) => setAccountForm((p) => ({ ...p, smtp_secure: e.target.checked }))}
                          className="w-4 h-4 accent-[#0070F2]"
                        />
                        <span>SSL / TLS</span>
                      </label>
                    </div>
                  </div>
                </div>

                {/* Initial Sync Window */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-200">
                      Initial Sync Window (Days)
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Fetches the most recent 90 days first; older history loads in chunks on demand.
                    </p>
                  </div>
                  <input
                    type="number"
                    min={7}
                    max={365}
                    value={accountForm.sync_window_days}
                    onChange={(e) =>
                      setAccountForm((p) => ({ ...p, sync_window_days: Number(e.target.value) || 90 }))
                    }
                    className="w-24 min-h-[44px] sm:min-h-0 px-3 py-1.5 text-sm sm:text-xs tabular-nums rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    aria-label="Initial sync window in days"
                  />
                </div>

                {/* Live Connection Test Result */}
                {testResult && (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 space-y-1.5 text-xs">
                    <div className="flex items-center gap-2">
                      {testResult.imap.ok ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                      )}
                      <span className="font-medium text-slate-800 dark:text-slate-100 break-words">
                        IMAP: {testResult.imap.ok ? 'Connected' : testResult.imap.error || 'Failed'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {testResult.smtp.ok ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                      )}
                      <span className="font-medium text-slate-800 dark:text-slate-100 break-words">
                        SMTP: {testResult.smtp.ok ? 'Verified' : testResult.smtp.error || 'Failed'}
                      </span>
                    </div>
                  </div>
                )}

                {accountForm.id && (
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={deletingAccount}
                      onClick={() => void handleDeleteAccount(accountForm.id!)}
                      className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-lg text-xs font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Disconnect Mailbox</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleTestAccount}
                      disabled={testingAccount}
                      className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      {testingAccount && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Test IMAP &amp; SMTP</span>
                    </button>
                  </div>
                )}
              </form>
            </div>
          )}
        </div>

        {/* Sticky Drawer Footer (Pinned on mobile for effortless thumb-zone Save) */}
        <div className="px-4 sm:px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] sm:min-h-0 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            Close
          </button>

          {tab === 'signature' && accounts.length > 0 && (
            <button
              type="submit"
              form="mail-signature-form"
              disabled={savingSignature}
              className="min-h-[44px] sm:min-h-0 flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              {savingSignature ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>{savingSignature ? 'Saving...' : 'Save E-Signature'}</span>
            </button>
          )}

          {tab === 'accounts' && (
            <button
              type="submit"
              form="mail-account-form"
              disabled={savingAccount}
              className="min-h-[44px] sm:min-h-0 flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              {savingAccount && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{savingAccount ? 'Saving...' : 'Save Mailbox'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
