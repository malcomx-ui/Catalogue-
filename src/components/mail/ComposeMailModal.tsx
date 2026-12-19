import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  X,
  Send,
  Paperclip,
  Save,
  Trash2,
  Link2,
  Loader2,
  FileText,
  Briefcase,
  Landmark,
  AlertCircle,
  Clock,
  PenLine,
  ChevronDown,
  ChevronUp,
  Check,
  Settings,
} from 'lucide-react';
import {
  MailService,
  buildSandboxedEmailDocument,
  formatBytesCompact,
  htmlToPlainText,
  plainTextToHtml,
  sanitizeSignatureHtmlClient,
  type EmailMessage,
  type LinkedMortgageCollection,
  type MailAccount,
  type MailLinkTargetsResponse,
  type MailUploadAttachment,
} from '../../services/mailService';

export type ComposeMode = 'new' | 'reply' | 'reply_all' | 'forward' | 'draft';

export interface ComposeMailModalProps {
  isOpen: boolean;
  mode: ComposeMode;
  accounts: MailAccount[];
  activeAccountId?: string;
  sourceMessage?: EmailMessage | null;
  onClose: () => void;
  onSent: (sentMsg: EmailMessage, meta?: { scheduled?: boolean }) => void;
  onDraftSaved: (draftMsg: EmailMessage) => void;
  onOpenSignatureSettings?: (accountId?: string) => void;
}

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function buildInitialSubject(mode: ComposeMode, source?: EmailMessage | null): string {
  const base = String(source?.subject || '').trim();
  if (!base || mode === 'new') return '';
  if (mode === 'draft') return base === '(No Subject)' ? '' : base;
  if (mode === 'forward') {
    return /^fwd?:/i.test(base) ? base : `Fwd: ${base}`;
  }
  return /^re:/i.test(base) ? base : `Re: ${base}`;
}

function buildInitialBody(mode: ComposeMode, source?: EmailMessage | null): string {
  if (!source || mode === 'new') return '';
  if (mode === 'draft') return source.text_body || '';
  const dateStr = source.date_sent ? new Date(source.date_sent).toLocaleString('en-GB') : '';
  const quoted = (source.text_body || source.snippet || '')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  if (mode === 'forward') {
    return `\n\n---------- Forwarded message ----------\nFrom: ${source.from_name} <${source.from_email}>\nDate: ${dateStr}\nSubject: ${source.subject}\nTo: ${source.to_addresses}\n\n${source.text_body || source.snippet || ''}`;
  }
  return `\n\nOn ${dateStr}, ${source.from_name || source.from_email} wrote:\n${quoted}`;
}

function toDatetimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function buildSchedulePresets(): Array<{ label: string; subtitle: string; iso: string }> {
  const now = new Date();
  const in2h = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  in2h.setSeconds(0, 0);

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 30, 0, 0);

  const nextMon = new Date(now);
  const daysUntilMon = ((8 - nextMon.getDay()) % 7) || 7;
  nextMon.setDate(nextMon.getDate() + daysUntilMon);
  nextMon.setHours(8, 30, 0, 0);

  const fmt = (d: Date) =>
    d.toLocaleString('en-GB', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });

  return [
    { label: 'Later Today (+2h)', subtitle: fmt(in2h), iso: in2h.toISOString() },
    { label: 'Tomorrow Morning', subtitle: fmt(tomorrow), iso: tomorrow.toISOString() },
    { label: 'Next Monday Morning', subtitle: fmt(nextMon), iso: nextMon.toISOString() },
  ];
}

export const ComposeMailModal: React.FC<ComposeMailModalProps> = ({
  isOpen,
  mode,
  accounts,
  activeAccountId,
  sourceMessage,
  onClose,
  onSent,
  onDraftSaved,
  onOpenSignatureSettings,
}) => {
  const defaultAccount =
    accounts.find((a) => a.id === activeAccountId) ||
    accounts.find((a) => a.is_default_account) ||
    accounts[0];

  const [accountId, setAccountId] = useState<string>(defaultAccount?.id || '');
  const [to, setTo] = useState<string>('');
  const [cc, setCc] = useState<string>('');
  const [bcc, setBcc] = useState<string>('');
  const [showCcBcc, setShowCcBcc] = useState<boolean>(false);
  const [subject, setSubject] = useState<string>('');
  const [body, setBody] = useState<string>('');
  const [attachments, setAttachments] = useState<MailUploadAttachment[]>([]);
  const [draftId, setDraftId] = useState<string | undefined>(undefined);

  // Active E-Signature (auto-inserted & editable before send)
  const [includeSignature, setIncludeSignature] = useState<boolean>(false);
  const [signatureHtml, setSignatureHtml] = useState<string>('');
  const [editingSignature, setEditingSignature] = useState<boolean>(false);
  const [signatureCustomized, setSignatureCustomized] = useState<boolean>(false);

  // Scheduled Send popover
  const [showScheduleMenu, setShowScheduleMenu] = useState<boolean>(false);
  const [customScheduleLocal, setCustomScheduleLocal] = useState<string>('');

  // Auto-save Draft indicator
  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<string>('');
  const lastAutosavedHashRef = useRef<string>('');

  // Optional Case / Mortgage Link
  const [showLinkPicker, setShowLinkPicker] = useState<boolean>(false);
  const [linkQuery, setLinkQuery] = useState<string>('');
  const [linkTargets, setLinkTargets] = useState<MailLinkTargetsResponse>({ cases: [], mortgages: [] });
  const [loadingTargets, setLoadingTargets] = useState<boolean>(false);
  const [linkedCase, setLinkedCase] = useState<{ id: string; label: string } | null>(null);
  const [linkedMortgage, setLinkedMortgage] = useState<{
    id: string;
    collection: LinkedMortgageCollection;
    label: string;
  } | null>(null);

  const [sending, setSending] = useState<boolean>(false);
  const [savingDraft, setSavingDraft] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isDark =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

  const resolveSignatureForAccount = useCallback(
    (acc: MailAccount | undefined, currentMode: ComposeMode) => {
      if (!acc) return { enabled: false, html: '' };
      const html = sanitizeSignatureHtmlClient(acc.signature_html || '');
      if (!html.trim()) return { enabled: false, html: '' };
      if (currentMode === 'draft') {
        return { enabled: false, html };
      }
      const shouldAutoInsert =
        currentMode === 'new'
          ? acc.signature_enabled_compose !== false
          : acc.signature_enabled_reply_forward !== false;
      return { enabled: shouldAutoInsert, html };
    },
    []
  );

  // Hydrate composer on open
  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    const chosen =
      accounts.find((a) => a.id === activeAccountId) ||
      accounts.find((a) => a.is_default_account) ||
      accounts[0];
    setAccountId(chosen?.id || '');
    setAttachments([]);
    setShowLinkPicker(false);
    setShowScheduleMenu(false);
    setEditingSignature(false);
    setSignatureCustomized(false);
    setAutoSaveState('idle');
    setLastSavedAt('');
    setLinkQuery('');

    const defaultSched = new Date(Date.now() + 2 * 60 * 60 * 1000);
    defaultSched.setMinutes(Math.ceil(defaultSched.getMinutes() / 15) * 15, 0, 0);
    setCustomScheduleLocal(toDatetimeLocalValue(defaultSched));

    let initTo = '';
    let initCc = '';
    let initBcc = '';
    let initSubject = '';
    let initBody = '';
    let initDraftId: string | undefined;

    if (mode === 'draft' && sourceMessage) {
      initDraftId = sourceMessage.id;
      initTo = sourceMessage.to_addresses || '';
      initCc = sourceMessage.cc_addresses || '';
      initBcc = sourceMessage.bcc_addresses || '';
      initSubject = buildInitialSubject(mode, sourceMessage);
      initBody = buildInitialBody(mode, sourceMessage);
      setShowCcBcc(Boolean(initCc || initBcc));
    } else if ((mode === 'reply' || mode === 'reply_all') && sourceMessage) {
      const activeEmail = (chosen?.email_address || '').toLowerCase();
      const replyTarget =
        sourceMessage.from_email && sourceMessage.from_email.toLowerCase() !== activeEmail
          ? sourceMessage.from_email
          : sourceMessage.to_addresses || '';
      initTo = replyTarget;
      if (mode === 'reply_all') {
        const extra = [sourceMessage.to_addresses, sourceMessage.cc_addresses]
          .filter(Boolean)
          .join(', ')
          .split(',')
          .map((s) => s.trim())
          .filter(
            (s) =>
              s &&
              !s.toLowerCase().includes(activeEmail) &&
              !s.toLowerCase().includes(replyTarget.toLowerCase())
          );
        initCc = Array.from(new Set(extra)).join(', ');
        setShowCcBcc(Boolean(initCc));
      } else {
        setShowCcBcc(false);
      }
      initSubject = buildInitialSubject(mode, sourceMessage);
      initBody = buildInitialBody(mode, sourceMessage);
    } else if (mode === 'forward' && sourceMessage) {
      setShowCcBcc(false);
      initSubject = buildInitialSubject(mode, sourceMessage);
      initBody = buildInitialBody(mode, sourceMessage);
    } else {
      setShowCcBcc(false);
    }

    setDraftId(initDraftId);
    setTo(initTo);
    setCc(initCc);
    setBcc(initBcc);
    setSubject(initSubject);
    setBody(initBody);

    const sig = resolveSignatureForAccount(chosen, mode);
    setIncludeSignature(sig.enabled);
    setSignatureHtml(sig.html);

    lastAutosavedHashRef.current = JSON.stringify({
      to: initTo,
      cc: initCc,
      bcc: initBcc,
      subject: initSubject,
      body: initBody,
      sig: sig.enabled ? sig.html : '',
    });

    if (sourceMessage?.linked_case_id) {
      setLinkedCase({
        id: sourceMessage.linked_case_id,
        label: sourceMessage.linked_case_label || sourceMessage.linked_case_id,
      });
    } else {
      setLinkedCase(null);
    }

    if (sourceMessage?.linked_mortgage_id) {
      setLinkedMortgage({
        id: sourceMessage.linked_mortgage_id,
        collection: sourceMessage.linked_mortgage_collection || '',
        label: sourceMessage.linked_mortgage_label || sourceMessage.linked_mortgage_id,
      });
    } else {
      setLinkedMortgage(null);
    }
  }, [isOpen, mode, sourceMessage, activeAccountId, accounts, resolveSignatureForAccount]);

  // Sync signature when sending account changes (unless user already edited it inline)
  useEffect(() => {
    if (!isOpen || signatureCustomized) return;
    const chosen = accounts.find((a) => a.id === accountId);
    if (!chosen) return;
    const sig = resolveSignatureForAccount(chosen, mode);
    setSignatureHtml(sig.html);
    if (mode !== 'draft') {
      setIncludeSignature(sig.enabled);
    }
  }, [accountId, accounts, isOpen, mode, signatureCustomized, resolveSignatureForAccount]);

  const buildCombinedPayload = useCallback(() => {
    const cleanSigHtml = includeSignature ? sanitizeSignatureHtmlClient(signatureHtml).trim() : '';
    const cleanSigText = cleanSigHtml ? htmlToPlainText(cleanSigHtml) : '';

    const finalTextBody = cleanSigText ? `${body}\n\n--\n${cleanSigText}` : body;
    const bodyHtml = plainTextToHtml(body);
    const finalHtmlBody = cleanSigHtml
      ? `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 14px; line-height: 1.6;">${bodyHtml}</div><div style="margin-top: 16px; padding-top: 12px; border-top: 1px solid #e2e8f0;">${cleanSigHtml}</div>`
      : `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 14px; line-height: 1.6;">${bodyHtml}</div>`;

    return { finalTextBody, finalHtmlBody };
  }, [body, includeSignature, signatureHtml]);

  const buildReferencesHeader = useCallback(() => {
    if (!sourceMessage || (mode !== 'reply' && mode !== 'reply_all')) return undefined;
    const parts = [sourceMessage.references, sourceMessage.message_id ? `<${sourceMessage.message_id}>` : '']
      .filter(Boolean)
      .join(' ')
      .trim();
    return parts || undefined;
  }, [mode, sourceMessage]);

  // Debounced Drafts Auto-Save (3.5s idle)
  useEffect(() => {
    if (!isOpen || sending || savingDraft || !accountId) return;
    const hasContent = Boolean(to.trim() || subject.trim() || body.trim());
    if (!hasContent) return;

    const currentHash = JSON.stringify({
      to,
      cc,
      bcc,
      subject,
      body,
      sig: includeSignature ? signatureHtml : '',
    });
    if (currentHash === lastAutosavedHashRef.current) return;

    const timer = window.setTimeout(() => {
      void (async () => {
        setAutoSaveState('saving');
        try {
          const { finalTextBody, finalHtmlBody } = buildCombinedPayload();
          const { draft } = await MailService.saveDraft({
            id: draftId,
            accountId,
            to,
            cc: cc || undefined,
            bcc: bcc || undefined,
            subject,
            text_body: finalTextBody,
            html_body: finalHtmlBody,
            in_reply_to:
              sourceMessage?.message_id && (mode === 'reply' || mode === 'reply_all')
                ? `<${sourceMessage.message_id}>`
                : undefined,
            references: buildReferencesHeader(),
            attachments,
            linked_case_id: linkedCase?.id || '',
            linked_case_label: linkedCase?.label || '',
            linked_mortgage_id: linkedMortgage?.id || '',
            linked_mortgage_collection: linkedMortgage?.collection || '',
            linked_mortgage_label: linkedMortgage?.label || '',
          });
          setDraftId(draft.id);
          lastAutosavedHashRef.current = currentHash;
          setAutoSaveState('saved');
          setLastSavedAt(
            new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
          );
          onDraftSaved(draft);
        } catch {
          setAutoSaveState('idle');
        }
      })();
    }, 3500);

    return () => window.clearTimeout(timer);
  }, [
    isOpen,
    sending,
    savingDraft,
    accountId,
    to,
    cc,
    bcc,
    subject,
    body,
    includeSignature,
    signatureHtml,
    draftId,
    attachments,
    linkedCase,
    linkedMortgage,
    mode,
    sourceMessage,
    buildCombinedPayload,
    buildReferencesHeader,
    onDraftSaved,
  ]);

  useEffect(() => {
    if (!showLinkPicker) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoadingTargets(true);
      try {
        const res = await MailService.searchLinkTargets(linkQuery);
        if (!cancelled) setLinkTargets(res);
      } catch {
        // ignore search errors
      } finally {
        if (!cancelled) setLoadingTargets(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [showLinkPicker, linkQuery]);

  if (!isOpen) return null;

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    let currentTotal = attachments.reduce((acc, a) => acc + a.size, 0);
    const added: MailUploadAttachment[] = [];

    for (const file of Array.from(files)) {
      if (file.size > MAX_FILE_BYTES) {
        setError(`"${file.name}" exceeds the 10 MB per-attachment limit.`);
        continue;
      }
      if (currentTotal + file.size > MAX_TOTAL_BYTES) {
        setError('Total attachments cannot exceed 20 MB.');
        break;
      }
      try {
        const b64 = await readFileAsBase64(file);
        added.push({
          filename: file.name,
          contentType: file.type || 'application/octet-stream',
          size: file.size,
          contentBase64: b64,
        });
        currentTotal += file.size;
      } catch (err: any) {
        setError(err?.message || `Failed to read "${file.name}".`);
      }
    }

    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added]);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSaveDraft = async () => {
    setSavingDraft(true);
    setError(null);
    try {
      const { finalTextBody, finalHtmlBody } = buildCombinedPayload();
      const { draft } = await MailService.saveDraft({
        id: draftId,
        accountId: accountId || undefined,
        to,
        cc: cc || undefined,
        bcc: bcc || undefined,
        subject,
        text_body: finalTextBody,
        html_body: finalHtmlBody,
        in_reply_to:
          sourceMessage?.message_id && (mode === 'reply' || mode === 'reply_all')
            ? `<${sourceMessage.message_id}>`
            : undefined,
        references: buildReferencesHeader(),
        attachments,
        linked_case_id: linkedCase?.id || '',
        linked_case_label: linkedCase?.label || '',
        linked_mortgage_id: linkedMortgage?.id || '',
        linked_mortgage_collection: linkedMortgage?.collection || '',
        linked_mortgage_label: linkedMortgage?.label || '',
      });
      setDraftId(draft.id);
      setAutoSaveState('saved');
      setLastSavedAt(
        new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
      );
      lastAutosavedHashRef.current = JSON.stringify({
        to,
        cc,
        bcc,
        subject,
        body,
        sig: includeSignature ? signatureHtml : '',
      });
      onDraftSaved(draft);
    } catch (err: any) {
      setError(err?.message || 'Failed to save draft.');
    } finally {
      setSavingDraft(false);
    }
  };

  const dispatchMail = async (scheduledIso?: string) => {
    if (!to.trim()) {
      setError('Enter at least one recipient email address in To.');
      return;
    }
    setSending(true);
    setShowScheduleMenu(false);
    setError(null);
    try {
      const { finalTextBody, finalHtmlBody } = buildCombinedPayload();
      const res = await MailService.sendMail({
        accountId: accountId || undefined,
        draftId,
        to: to.trim(),
        cc: cc.trim() || undefined,
        bcc: bcc.trim() || undefined,
        subject: subject.trim() || '(No Subject)',
        text_body: finalTextBody,
        html_body: finalHtmlBody,
        scheduled_send_at: scheduledIso,
        in_reply_to:
          sourceMessage?.message_id && (mode === 'reply' || mode === 'reply_all')
            ? `<${sourceMessage.message_id}>`
            : undefined,
        references: buildReferencesHeader(),
        attachments,
        linked_case_id: linkedCase?.id || '',
        linked_case_label: linkedCase?.label || '',
        linked_mortgage_id: linkedMortgage?.id || '',
        linked_mortgage_collection: linkedMortgage?.collection || '',
        linked_mortgage_label: linkedMortgage?.label || '',
      });
      onSent(res.message, { scheduled: Boolean(res.scheduled || scheduledIso) });
    } catch (err: any) {
      setError(err?.message || 'Failed to send email.');
    } finally {
      setSending(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    await dispatchMail();
  };

  const handleCustomScheduleSubmit = async () => {
    if (!customScheduleLocal) {
      setError('Choose a date and time for scheduled delivery.');
      return;
    }
    const parsed = new Date(customScheduleLocal);
    if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now() + 60_000) {
      setError('Scheduled send time must be at least 1 minute in the future.');
      return;
    }
    await dispatchMail(parsed.toISOString());
  };

  const schedulePresets = buildSchedulePresets();

  const modalTitle =
    mode === 'reply'
      ? 'Reply'
      : mode === 'reply_all'
        ? 'Reply All'
        : mode === 'forward'
          ? 'Forward'
          : mode === 'draft'
            ? 'Edit Draft'
            : 'New Message';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-stretch sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={modalTitle}
    >
      <div className="w-full h-[100dvh] sm:h-auto sm:max-w-3xl sm:max-h-[92vh] flex flex-col rounded-none sm:rounded-xl bg-white dark:bg-slate-900 border-0 sm:border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        {/* Compact Sticky Header */}
        <div className="px-4 sm:px-5 py-2.5 sm:py-3.5 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
              {modalTitle}
            </h2>
            {accounts.length > 1 ? (
              <select
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="max-w-[170px] sm:max-w-none min-h-[36px] sm:min-h-0 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#0070F2] truncate"
                aria-label="Send from mailbox"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.email_address}
                  </option>
                ))}
              </select>
            ) : accounts[0] ? (
              <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {accounts[0].email_address}
              </span>
            ) : null}

            {autoSaveState !== 'idle' && (
              <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-slate-400 dark:text-slate-500 tabular-nums whitespace-nowrap">
                <span aria-hidden="true">·</span>
                {autoSaveState === 'saving' ? (
                  <span>Saving draft...</span>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <Check className="w-3 h-3 text-emerald-500" />
                    <span>Saved {lastSavedAt}</span>
                  </span>
                )}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:p-1.5 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            aria-label="Close composer"
          >
            <X className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSend} className="flex flex-col flex-1 min-h-0">
          <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-3 space-y-2.5 min-w-0">
            {error && (
              <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="break-words">{error}</span>
              </div>
            )}

            {/* Mobile Auto-Save indicator when saved */}
            {autoSaveState !== 'idle' && (
              <div className="sm:hidden flex items-center gap-1 text-[11px] text-slate-400 dark:text-slate-500 tabular-nums">
                {autoSaveState === 'saving' ? (
                  <span>Saving draft...</span>
                ) : (
                  <>
                    <Check className="w-3 h-3 text-emerald-500" />
                    <span>Draft auto-saved at {lastSavedAt}</span>
                  </>
                )}
              </div>
            )}

            {/* To + Collapsible Cc/Bcc Toggle */}
            <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-1.5 sm:pb-2">
              <label htmlFor="mail-to" className="text-xs font-medium text-slate-500 dark:text-slate-400 w-12 sm:w-14 shrink-0">
                To
              </label>
              <input
                id="mail-to"
                type="text"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="recipient@domain.com"
                className="flex-1 min-w-0 min-h-[42px] sm:min-h-0 bg-transparent text-base sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                required
              />
              <button
                type="button"
                onClick={() => setShowCcBcc((v) => !v)}
                className="min-h-[42px] sm:min-h-0 px-2 inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-[#0070F2] dark:text-slate-400 dark:hover:text-blue-400 whitespace-nowrap shrink-0 cursor-pointer"
                aria-expanded={showCcBcc}
              >
                <span>{showCcBcc ? 'Hide Cc' : 'Cc / Bcc'}</span>
                {showCcBcc ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>

            {/* Collapsible Cc & Bcc */}
            {showCcBcc && (
              <>
                <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-1.5 sm:pb-2">
                  <label htmlFor="mail-cc" className="text-xs font-medium text-slate-500 dark:text-slate-400 w-12 sm:w-14 shrink-0">
                    Cc
                  </label>
                  <input
                    id="mail-cc"
                    type="text"
                    value={cc}
                    onChange={(e) => setCc(e.target.value)}
                    placeholder="cc@domain.com"
                    className="flex-1 min-w-0 min-h-[42px] sm:min-h-0 bg-transparent text-base sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-1.5 sm:pb-2">
                  <label htmlFor="mail-bcc" className="text-xs font-medium text-slate-500 dark:text-slate-400 w-12 sm:w-14 shrink-0">
                    Bcc
                  </label>
                  <input
                    id="mail-bcc"
                    type="text"
                    value={bcc}
                    onChange={(e) => setBcc(e.target.value)}
                    placeholder="bcc@domain.com"
                    className="flex-1 min-w-0 min-h-[42px] sm:min-h-0 bg-transparent text-base sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                  />
                </div>
              </>
            )}

            {/* Subject */}
            <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-1.5 sm:pb-2">
              <label htmlFor="mail-subject" className="text-xs font-medium text-slate-500 dark:text-slate-400 w-12 sm:w-14 shrink-0">
                Subject
              </label>
              <input
                id="mail-subject"
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject"
                className="flex-1 min-w-0 min-h-[42px] sm:min-h-0 bg-transparent text-base sm:text-sm font-medium text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
            </div>

            {/* Active Case / Mortgage Links */}
            {(linkedCase || linkedMortgage) && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-xs text-slate-600 dark:text-slate-300">
                {linkedCase && (
                  <div className="inline-flex items-center gap-1.5 max-w-full">
                    <Briefcase className="w-3.5 h-3.5 text-[#0070F2] shrink-0" />
                    <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                      Case: {linkedCase.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => setLinkedCase(null)}
                      className="min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                      title="Remove case link"
                      aria-label="Remove case link"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {linkedMortgage && (
                  <div className="inline-flex items-center gap-1.5 max-w-full">
                    <Landmark className="w-3.5 h-3.5 text-[#0070F2] shrink-0" />
                    <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                      Mortgage: {linkedMortgage.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => setLinkedMortgage(null)}
                      className="min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                      title="Remove mortgage link"
                      aria-label="Remove mortgage link"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Responsive Case / Mortgage Link Picker Drawer */}
            {showLinkPicker && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Link to Litigation Case or Mortgage File
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowLinkPicker(false)}
                    className="min-h-[36px] sm:min-h-0 px-2 text-xs font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    Done
                  </button>
                </div>
                <input
                  type="text"
                  value={linkQuery}
                  onChange={(e) => setLinkQuery(e.target.value)}
                  placeholder="Search file number, borrower, PRN, RIM..."
                  className="w-full min-h-[42px] sm:min-h-0 px-3 py-1.5 text-sm sm:text-xs rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                />
                {loadingTargets ? (
                  <div className="flex items-center gap-2 text-xs text-slate-500 py-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Searching firm records...</span>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-56 overflow-y-auto">
                    <div>
                      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                        Litigation Cases ({linkTargets.cases.length})
                      </p>
                      <div className="space-y-1">
                        {linkTargets.cases.length === 0 ? (
                          <p className="text-xs text-slate-400">No matching cases.</p>
                        ) : (
                          linkTargets.cases.slice(0, 10).map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => setLinkedCase({ id: c.id, label: c.label })}
                              className={`w-full min-h-[44px] sm:min-h-0 text-left px-2.5 py-2 sm:py-1.5 rounded text-xs transition-colors cursor-pointer ${
                                linkedCase?.id === c.id
                                  ? 'bg-[#0070F2] text-white'
                                  : 'hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200'
                              }`}
                            >
                              <div className="font-medium truncate">{c.label}</div>
                              <div
                                className={`text-[11px] truncate ${
                                  linkedCase?.id === c.id
                                    ? 'text-blue-100'
                                    : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                {c.subtitle}
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                    <div>
                      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                        Mortgages ({linkTargets.mortgages.length})
                      </p>
                      <div className="space-y-1">
                        {linkTargets.mortgages.length === 0 ? (
                          <p className="text-xs text-slate-400">No matching mortgages.</p>
                        ) : (
                          linkTargets.mortgages.slice(0, 10).map((m) => (
                            <button
                              key={`${m.collection}:${m.id}`}
                              type="button"
                              onClick={() =>
                                setLinkedMortgage({
                                  id: m.id,
                                  collection: m.collection,
                                  label: m.label,
                                })
                              }
                              className={`w-full min-h-[44px] sm:min-h-0 text-left px-2.5 py-2 sm:py-1.5 rounded text-xs transition-colors cursor-pointer ${
                                linkedMortgage?.id === m.id
                                  ? 'bg-[#0070F2] text-white'
                                  : 'hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200'
                              }`}
                            >
                              <div className="font-medium truncate">{m.label}</div>
                              <div
                                className={`text-[11px] truncate ${
                                  linkedMortgage?.id === m.id
                                    ? 'text-blue-100'
                                    : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                {m.subtitle}
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Message Body */}
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={8}
              placeholder="Write your message..."
              className="w-full bg-transparent text-base sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 leading-relaxed focus:outline-none resize-y min-h-[160px] sm:min-h-[175px]"
            />

            {/* Editable Active E-Signature Section */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <label className="min-h-[40px] sm:min-h-0 inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeSignature}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setIncludeSignature(next);
                      setSignatureCustomized(true);
                      if (next && !signatureHtml.trim()) {
                        setEditingSignature(true);
                      }
                    }}
                    className="w-4 h-4 accent-[#0070F2] rounded cursor-pointer"
                  />
                  <PenLine className="w-3.5 h-3.5 text-[#0070F2]" />
                  <span>Include E-Signature</span>
                </label>

                <div className="flex items-center gap-3">
                  {includeSignature && (
                    <button
                      type="button"
                      onClick={() => setEditingSignature((v) => !v)}
                      className="min-h-[36px] sm:min-h-0 text-xs sm:text-[11px] font-medium text-[#0070F2] dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {editingSignature ? 'Done Editing' : 'Edit Before Send'}
                    </button>
                  )}
                  {onOpenSignatureSettings && (
                    <button
                      type="button"
                      onClick={() => onOpenSignatureSettings(accountId)}
                      className="min-h-[36px] sm:min-h-0 inline-flex items-center gap-1 text-xs sm:text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <Settings className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                      <span>Settings</span>
                    </button>
                  )}
                </div>
              </div>

              {includeSignature && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/60 p-2.5 space-y-2">
                  {editingSignature ? (
                    <textarea
                      value={signatureHtml}
                      onChange={(e) => {
                        setSignatureHtml(e.target.value);
                        setSignatureCustomized(true);
                      }}
                      rows={4}
                      placeholder="Enter HTML or plain text e-signature..."
                      className="w-full px-2.5 py-2 text-xs font-mono rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                  ) : null}

                  {signatureHtml.trim() ? (
                    <div className="overflow-auto max-h-[190px]">
                      <iframe
                        title="Active email signature preview"
                        sandbox="allow-popups allow-popups-to-escape-sandbox"
                        srcDoc={buildSandboxedEmailDocument(signatureHtml, isDark)}
                        className="w-full min-h-[140px] border-0 bg-transparent rounded"
                      />
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-400">
                      No signature saved for this mailbox yet. Tap Edit Before Send or Settings to add one.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Wrapped Pending Attachments */}
            {attachments.length > 0 && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                  Attachments ({attachments.length})
                </p>
                <div className="flex flex-wrap gap-2">
                  {attachments.map((att, idx) => (
                    <div
                      key={`${att.filename}-${idx}`}
                      className="min-h-[44px] sm:min-h-0 max-w-full inline-flex items-center gap-2 px-3 sm:px-2.5 py-2 sm:py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-200"
                    >
                      <FileText className="w-3.5 h-3.5 text-[#0070F2] shrink-0" />
                      <span className="max-w-[160px] sm:max-w-[180px] truncate font-medium">
                        {att.filename}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                        {formatBytesCompact(att.size)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                        aria-label={`Remove ${att.filename}`}
                      >
                        <X className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Touch-Friendly Footer Toolbar (44px+ buttons on mobile) */}
          <div className="px-4 sm:px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0 relative">
            <div className="flex items-center gap-2 flex-wrap">
              {/* Split Send + Schedule Send Control */}
              <div className="inline-flex items-stretch rounded-lg overflow-hidden shadow-xs">
                <button
                  type="submit"
                  disabled={sending}
                  className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-2 px-4 py-2 bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-60 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {sending ? <Loader2 className="w-4 h-4 sm:w-3.5 sm:h-3.5 animate-spin" /> : <Send className="w-4 h-4 sm:w-3.5 sm:h-3.5" />}
                  <span>{sending ? 'Sending...' : 'Send'}</span>
                </button>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => setShowScheduleMenu((v) => !v)}
                  className="min-h-[44px] min-w-[40px] sm:min-h-0 sm:min-w-0 px-2.5 sm:px-2 py-2 bg-[#0057D2] hover:bg-[#0046AB] disabled:opacity-60 text-white border-l border-blue-400/40 inline-flex items-center justify-center transition-colors cursor-pointer"
                  aria-label="Schedule send options"
                  title="Schedule Send"
                >
                  <ChevronDown className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                </button>
              </div>

              {/* Scheduled Send Popover (Safe Viewport Positioning on Mobile) */}
              {showScheduleMenu && (
                <div className="fixed sm:absolute inset-x-3 sm:inset-x-auto sm:left-5 bottom-20 sm:bottom-14 z-30 w-auto sm:w-72 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                      <Clock className="w-3.5 h-3.5 text-[#0070F2]" />
                      <span>Schedule Send</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowScheduleMenu(false)}
                      className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      aria-label="Close schedule options"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="space-y-1">
                    {schedulePresets.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => void dispatchMail(preset.iso)}
                        className="w-full min-h-[44px] sm:min-h-0 flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      >
                        <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                          {preset.label}
                        </span>
                        <span className="text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                          {preset.subtitle}
                        </span>
                      </button>
                    ))}
                  </div>

                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      Custom date &amp; time
                    </label>
                    <input
                      type="datetime-local"
                      value={customScheduleLocal}
                      onChange={(e) => setCustomScheduleLocal(e.target.value)}
                      className="w-full min-h-[44px] sm:min-h-0 px-2.5 py-1.5 text-sm sm:text-xs tabular-nums rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCustomScheduleSubmit()}
                      className="w-full min-h-[44px] sm:min-h-0 py-2 sm:py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      Queue Scheduled Send
                    </button>
                  </div>
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => void handleFilesSelected(e.target.files)}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                aria-label="Attach files"
              >
                <Paperclip className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                <span className="hidden xs:inline sm:inline">Attach</span>
              </button>

              <button
                type="button"
                onClick={() => setShowLinkPicker((v) => !v)}
                className={`min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  showLinkPicker || linkedCase || linkedMortgage
                    ? 'border-[#0070F2] bg-blue-50 dark:bg-blue-950/40 text-[#0070F2] dark:text-blue-400'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                }`}
                aria-label="Link case or mortgage"
              >
                <Link2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                <span className="hidden sm:inline">Link Matter</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={handleSaveDraft}
                disabled={savingDraft}
                className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                aria-label="Save draft"
              >
                {savingDraft ? (
                  <Loader2 className="w-4 h-4 sm:w-3.5 sm:h-3.5 animate-spin" />
                ) : (
                  <Save className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                )}
                <span className="hidden sm:inline">Save Draft</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Close composer"
                aria-label="Close composer"
              >
                <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                <span className="hidden sm:inline">Close</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
