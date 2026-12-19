import React, { useState, useEffect, useRef } from 'react';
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
} from 'lucide-react';
import {
  MailService,
  formatBytesCompact,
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
  onSent: (sentMsg: EmailMessage) => void;
  onDraftSaved: (draftMsg: EmailMessage) => void;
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

export const ComposeMailModal: React.FC<ComposeMailModalProps> = ({
  isOpen,
  mode,
  accounts,
  activeAccountId,
  sourceMessage,
  onClose,
  onSent,
  onDraftSaved,
}) => {
  const [accountId, setAccountId] = useState<string>(activeAccountId || accounts[0]?.id || '');
  const [to, setTo] = useState<string>('');
  const [cc, setCc] = useState<string>('');
  const [bcc, setBcc] = useState<string>('');
  const [showCcBcc, setShowCcBcc] = useState<boolean>(false);
  const [subject, setSubject] = useState<string>('');
  const [body, setBody] = useState<string>('');
  const [attachments, setAttachments] = useState<MailUploadAttachment[]>([]);
  const [draftId, setDraftId] = useState<string | undefined>(undefined);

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

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setAccountId(activeAccountId || accounts[0]?.id || '');
    setAttachments([]);
    setShowLinkPicker(false);
    setLinkQuery('');

    if (mode === 'draft' && sourceMessage) {
      setDraftId(sourceMessage.id);
      setTo(sourceMessage.to_addresses || '');
      setCc(sourceMessage.cc_addresses || '');
      setBcc(sourceMessage.bcc_addresses || '');
      setShowCcBcc(Boolean(sourceMessage.cc_addresses || sourceMessage.bcc_addresses));
      setSubject(buildInitialSubject(mode, sourceMessage));
      setBody(buildInitialBody(mode, sourceMessage));
    } else if ((mode === 'reply' || mode === 'reply_all') && sourceMessage) {
      setDraftId(undefined);
      const activeEmail = (accounts.find((a) => a.id === (activeAccountId || accounts[0]?.id))?.email_address || '').toLowerCase();
      const replyTarget =
        sourceMessage.from_email && sourceMessage.from_email.toLowerCase() !== activeEmail
          ? sourceMessage.from_email
          : sourceMessage.to_addresses || '';
      setTo(replyTarget);
      if (mode === 'reply_all') {
        const extra = [sourceMessage.to_addresses, sourceMessage.cc_addresses]
          .filter(Boolean)
          .join(', ')
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s && !s.toLowerCase().includes(activeEmail) && !s.toLowerCase().includes(replyTarget.toLowerCase()));
        const uniqueCc = Array.from(new Set(extra)).join(', ');
        setCc(uniqueCc);
        setShowCcBcc(Boolean(uniqueCc));
      } else {
        setCc('');
        setShowCcBcc(false);
      }
      setBcc('');
      setSubject(buildInitialSubject(mode, sourceMessage));
      setBody(buildInitialBody(mode, sourceMessage));
    } else if (mode === 'forward' && sourceMessage) {
      setDraftId(undefined);
      setTo('');
      setCc('');
      setBcc('');
      setShowCcBcc(false);
      setSubject(buildInitialSubject(mode, sourceMessage));
      setBody(buildInitialBody(mode, sourceMessage));
    } else {
      setDraftId(undefined);
      setTo('');
      setCc('');
      setBcc('');
      setShowCcBcc(false);
      setSubject('');
      setBody('');
    }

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
  }, [isOpen, mode, sourceMessage, activeAccountId, accounts]);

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

  const buildReferencesHeader = () => {
    if (!sourceMessage || (mode !== 'reply' && mode !== 'reply_all')) return undefined;
    const parts = [sourceMessage.references, sourceMessage.message_id ? `<${sourceMessage.message_id}>` : '']
      .filter(Boolean)
      .join(' ')
      .trim();
    return parts || undefined;
  };

  const handleSaveDraft = async () => {
    setSavingDraft(true);
    setError(null);
    try {
      const { draft } = await MailService.saveDraft({
        id: draftId,
        accountId: accountId || undefined,
        to,
        cc: cc || undefined,
        bcc: bcc || undefined,
        subject,
        text_body: body,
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
      onDraftSaved(draft);
    } catch (err: any) {
      setError(err?.message || 'Failed to save draft.');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!to.trim()) {
      setError('Enter at least one recipient email address in To.');
      return;
    }
    setSending(true);
    setError(null);
    try {
      const { message } = await MailService.sendMail({
        accountId: accountId || undefined,
        draftId,
        to: to.trim(),
        cc: cc.trim() || undefined,
        bcc: bcc.trim() || undefined,
        subject: subject.trim() || '(No Subject)',
        text_body: body,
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
      onSent(message);
    } catch (err: any) {
      setError(err?.message || 'Failed to send email.');
    } finally {
      setSending(false);
    }
  };

  const modalTitle =
    mode === 'reply'
      ? 'Reply'
      : mode === 'reply_all'
        ? 'Reply All'
        : mode === 'forward'
          ? 'Forward Message'
          : mode === 'draft'
            ? 'Edit Draft'
            : 'New Message';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={modalTitle}
    >
      <div className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
              {modalTitle}
            </h2>
            {accounts.length > 1 ? (
              <select
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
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
                From {accounts[0].email_address}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            aria-label="Close composer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSend} className="flex flex-col flex-1 min-h-0">
          <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2.5">
            {error && (
              <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {/* To */}
            <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
              <label htmlFor="mail-to" className="text-xs font-medium text-slate-500 dark:text-slate-400 w-14 shrink-0">
                To
              </label>
              <input
                id="mail-to"
                type="text"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="recipient@domain.com, another@domain.com"
                className="flex-1 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                required
              />
              {!showCcBcc && (
                <button
                  type="button"
                  onClick={() => setShowCcBcc(true)}
                  className="text-xs font-medium text-slate-500 hover:text-[#0070F2] dark:text-slate-400 dark:hover:text-blue-400 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Cc / Bcc
                </button>
              )}
            </div>

            {/* Cc & Bcc */}
            {showCcBcc && (
              <>
                <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
                  <label htmlFor="mail-cc" className="text-xs font-medium text-slate-500 dark:text-slate-400 w-14 shrink-0">
                    Cc
                  </label>
                  <input
                    id="mail-cc"
                    type="text"
                    value={cc}
                    onChange={(e) => setCc(e.target.value)}
                    placeholder="cc@domain.com"
                    className="flex-1 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
                  <label htmlFor="mail-bcc" className="text-xs font-medium text-slate-500 dark:text-slate-400 w-14 shrink-0">
                    Bcc
                  </label>
                  <input
                    id="mail-bcc"
                    type="text"
                    value={bcc}
                    onChange={(e) => setBcc(e.target.value)}
                    placeholder="bcc@domain.com"
                    className="flex-1 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                  />
                </div>
              </>
            )}

            {/* Subject */}
            <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
              <label htmlFor="mail-subject" className="text-xs font-medium text-slate-500 dark:text-slate-400 w-14 shrink-0">
                Subject
              </label>
              <input
                id="mail-subject"
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject"
                className="flex-1 bg-transparent text-sm font-medium text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
            </div>

            {/* Active Case / Mortgage Links */}
            {(linkedCase || linkedMortgage) && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-xs text-slate-600 dark:text-slate-300">
                {linkedCase && (
                  <div className="inline-flex items-center gap-1.5">
                    <Briefcase className="w-3.5 h-3.5 text-[#0070F2]" />
                    <span className="font-medium text-slate-800 dark:text-slate-100">
                      Case: {linkedCase.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => setLinkedCase(null)}
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      title="Remove case link"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                {linkedMortgage && (
                  <div className="inline-flex items-center gap-1.5">
                    <Landmark className="w-3.5 h-3.5 text-[#0070F2]" />
                    <span className="font-medium text-slate-800 dark:text-slate-100">
                      Mortgage: {linkedMortgage.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => setLinkedMortgage(null)}
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      title="Remove mortgage link"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Case / Mortgage Link Picker Drawer */}
            {showLinkPicker && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Link to Litigation Case or Mortgage File
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowLinkPicker(false)}
                    className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    Done
                  </button>
                </div>
                <input
                  type="text"
                  value={linkQuery}
                  onChange={(e) => setLinkQuery(e.target.value)}
                  placeholder="Search file number, borrower name, PRN, RIM..."
                  className="w-full px-3 py-1.5 text-xs rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                />
                {loadingTargets ? (
                  <div className="flex items-center gap-2 text-xs text-slate-500 py-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Searching firm records...</span>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-44 overflow-y-auto">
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
                              className={`w-full text-left px-2 py-1.5 rounded text-xs transition-colors cursor-pointer ${
                                linkedCase?.id === c.id
                                  ? 'bg-[#0070F2] text-white'
                                  : 'hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200'
                              }`}
                            >
                              <div className="font-medium truncate">{c.label}</div>
                              <div className={`text-[11px] truncate ${linkedCase?.id === c.id ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'}`}>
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
                              className={`w-full text-left px-2 py-1.5 rounded text-xs transition-colors cursor-pointer ${
                                linkedMortgage?.id === m.id
                                  ? 'bg-[#0070F2] text-white'
                                  : 'hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200'
                              }`}
                            >
                              <div className="font-medium truncate">{m.label}</div>
                              <div className={`text-[11px] truncate ${linkedMortgage?.id === m.id ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'}`}>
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
              rows={11}
              placeholder="Write your message..."
              className="w-full bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 leading-relaxed focus:outline-none resize-y min-h-[200px]"
            />

            {/* Pending Attachments */}
            {attachments.length > 0 && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                  Attachments ({attachments.length})
                </p>
                <div className="flex flex-wrap gap-2">
                  {attachments.map((att, idx) => (
                    <div
                      key={`${att.filename}-${idx}`}
                      className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-200"
                    >
                      <FileText className="w-3.5 h-3.5 text-[#0070F2] shrink-0" />
                      <span className="max-w-[180px] truncate font-medium">{att.filename}</span>
                      <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                        {formatBytesCompact(att.size)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-rose-600 cursor-pointer"
                        aria-label={`Remove ${att.filename}`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Footer Toolbar */}
          <div className="px-5 py-3 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={sending}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-60 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span>{sending ? 'Sending...' : 'Send'}</span>
              </button>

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
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Paperclip className="w-3.5 h-3.5" />
                <span>Attach</span>
              </button>

              <button
                type="button"
                onClick={() => setShowLinkPicker((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  showLinkPicker || linkedCase || linkedMortgage
                    ? 'border-[#0070F2] bg-blue-50 dark:bg-blue-950/40 text-[#0070F2] dark:text-blue-400'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                }`}
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>Link Matter</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSaveDraft}
                disabled={savingDraft}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {savingDraft ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                <span>Save Draft</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Discard and close"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Close</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
