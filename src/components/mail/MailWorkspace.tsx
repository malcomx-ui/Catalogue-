import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Mail,
  Inbox,
  Star,
  Send,
  FileEdit,
  Archive,
  Trash2,
  Search,
  RefreshCw,
  History,
  Settings,
  Paperclip,
  Reply,
  ReplyAll,
  Forward,
  Link2,
  Briefcase,
  Landmark,
  Download,
  Loader2,
  CheckCircle2,
  AlertCircle,
  MailOpen,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  Plus,
  X,
  ShieldCheck,
} from 'lucide-react';
import {
  MailService,
  buildSandboxedEmailDocument,
  formatBytesCompact,
  type EmailMessage,
  type LinkedMortgageCollection,
  type MailAccount,
  type MailFolder,
  type MailFolderCounts,
  type MailLinkTargetsResponse,
} from '../../services/mailService';
import { ComposeMailModal, type ComposeMode } from './ComposeMailModal';

const DEFAULT_COUNTS: MailFolderCounts = {
  inbox: 0,
  inboxUnread: 0,
  starred: 0,
  sent: 0,
  drafts: 0,
  archive: 0,
  trash: 0,
};

function formatShortMailDate(iso?: string): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const now = new Date();
  const sameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate();
  if (sameDay) {
    return dt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  const sameYear = dt.getFullYear() === now.getFullYear();
  return dt.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    ...(sameYear ? {} : { year: '2-digit' }),
  });
}

function formatFullMailDate(iso?: string): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('en-GB', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatWindowDate(iso?: string): string {
  if (!iso) return 'Last 90 days';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Last 90 days';
  return dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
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
};

export const MailWorkspace: React.FC = () => {
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<string>('');
  const [folder, setFolder] = useState<MailFolder>('inbox');
  const [searchInput, setSearchInput] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [totalItems, setTotalItems] = useState<number>(0);
  const [counts, setCounts] = useState<MailFolderCounts>(DEFAULT_COUNTS);

  const [messages, setMessages] = useState<EmailMessage[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState<boolean>(true);
  const [loadingList, setLoadingList] = useState<boolean>(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedMessage, setSelectedMessage] = useState<EmailMessage | null>(null);
  const [threadMessages, setThreadMessages] = useState<EmailMessage[]>([]);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [viewPlainText, setViewPlainText] = useState<boolean>(false);

  const [syncing, setSyncing] = useState<boolean>(false);
  const [backfilling, setBackfilling] = useState<boolean>(false);
  const [statusNotice, setStatusNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Compose Modal State
  const [composeOpen, setComposeOpen] = useState<boolean>(false);
  const [composeMode, setComposeMode] = useState<ComposeMode>('new');
  const [composeSource, setComposeSource] = useState<EmailMessage | null>(null);

  // Account Settings Modal State
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [accountForm, setAccountForm] = useState<AccountFormState>(EMPTY_ACCOUNT_FORM);
  const [savingAccount, setSavingAccount] = useState<boolean>(false);
  const [testingAccount, setTestingAccount] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<{
    imap: { ok: boolean; error?: string };
    smtp: { ok: boolean; error?: string };
  } | null>(null);

  // Link Matter Popover inside Reading Pane
  const [linkModalOpen, setLinkModalOpen] = useState<boolean>(false);
  const [linkSearch, setLinkSearch] = useState<string>('');
  const [linkTargets, setLinkTargets] = useState<MailLinkTargetsResponse>({ cases: [], mortgages: [] });
  const [loadingLinkTargets, setLoadingLinkTargets] = useState<boolean>(false);
  const [savingLink, setSavingLink] = useState<boolean>(false);

  const isDark =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) || accounts[0] || null,
    [accounts, activeAccountId]
  );

  const loadAccounts = useCallback(async () => {
    setLoadingAccounts(true);
    try {
      const list = await MailService.listAccounts();
      setAccounts(list);
      setActiveAccountId((prev) => {
        if (prev && list.some((a) => a.id === prev)) return prev;
        return list[0]?.id || '';
      });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to load mail accounts.' });
    } finally {
      setLoadingAccounts(false);
    }
  }, []);

  const loadMessages = useCallback(
    async (opts?: { keepSelection?: boolean }) => {
      if (!activeAccount?.id) {
        setMessages([]);
        setCounts(DEFAULT_COUNTS);
        setTotalItems(0);
        setTotalPages(1);
        return;
      }
      setLoadingList(true);
      try {
        const res = await MailService.listMessages({
          accountId: activeAccount.id,
          folder,
          q: searchQuery,
          page,
          perPage: 40,
        });
        setMessages(res.items);
        setCounts(res.counts);
        setTotalItems(res.totalItems);
        setTotalPages(res.totalPages);
        if (!opts?.keepSelection) {
          setSelectedId((prev) => (prev && res.items.some((m) => m.id === prev) ? prev : null));
        }
      } catch (err: any) {
        setStatusNotice({ type: 'error', text: err?.message || 'Failed to load messages.' });
      } finally {
        setLoadingList(false);
      }
    },
    [activeAccount?.id, folder, searchQuery, page]
  );

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  useEffect(() => {
    void loadMessages({ keepSelection: true });
  }, [loadMessages]);

  // Debounced search
  useEffect(() => {
    const t = window.setTimeout(() => {
      setPage(1);
      setSearchQuery(searchInput.trim());
    }, 220);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // Load full message detail when selectedId changes
  useEffect(() => {
    if (!selectedId) {
      setSelectedMessage(null);
      setThreadMessages([]);
      return;
    }
    let cancelled = false;
    setLoadingDetail(true);
    setViewPlainText(false);
    setLinkModalOpen(false);
    void MailService.getMessage(selectedId)
      .then(async ({ message, threadMessages: thread }) => {
        if (cancelled) return;
        setSelectedMessage(message);
        setThreadMessages(thread);
        if (!message.is_read) {
          try {
            const updated = await MailService.updateMessage(message.id, { is_read: true });
            if (!cancelled) {
              setSelectedMessage(updated);
              setMessages((prev) =>
                prev.map((m) => (m.id === updated.id ? { ...m, is_read: true } : m))
              );
              setCounts((prev) => ({
                ...prev,
                inboxUnread: Math.max(0, prev.inboxUnread - (message.folder === 'inbox' ? 1 : 0)),
              }));
            }
          } catch {
            // ignore mark-read failure
          }
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          setStatusNotice({ type: 'error', text: err?.message || 'Failed to open email.' });
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  // Load link targets when Link Matter modal opens
  useEffect(() => {
    if (!linkModalOpen) return;
    let cancelled = false;
    const t = window.setTimeout(async () => {
      setLoadingLinkTargets(true);
      try {
        const res = await MailService.searchLinkTargets(linkSearch);
        if (!cancelled) setLinkTargets(res);
      } catch {
        // ignore
      } finally {
        if (!cancelled) setLoadingLinkTargets(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [linkModalOpen, linkSearch]);

  const handleSyncNow = async () => {
    if (!activeAccount?.id) {
      openSettingsForNew();
      return;
    }
    setSyncing(true);
    setStatusNotice(null);
    try {
      const res = await MailService.syncNow(activeAccount.id);
      if (res.account) {
        setAccounts((prev) => prev.map((a) => (a.id === res.account!.id ? res.account! : a)));
      }
      await loadMessages({ keepSelection: true });
      setStatusNotice({
        type: 'success',
        text:
          res.fetchedCount > 0
            ? `Synced ${res.fetchedCount} new message${res.fetchedCount === 1 ? '' : 's'} (${res.skippedDuplicates} duplicates skipped).`
            : `Mailbox up to date (${res.skippedDuplicates} already synced).`,
      });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'IMAP sync failed.' });
    } finally {
      setSyncing(false);
    }
  };

  const handleLoadOlderHistory = async () => {
    if (!activeAccount?.id) return;
    setBackfilling(true);
    setStatusNotice(null);
    try {
      const res = await MailService.loadOlderHistory(activeAccount.id, 90);
      if (res.account) {
        setAccounts((prev) => prev.map((a) => (a.id === res.account!.id ? res.account! : a)));
      }
      await loadMessages({ keepSelection: true });
      setStatusNotice({
        type: 'success',
        text:
          res.fetchedCount > 0
            ? `Loaded ${res.fetchedCount} older message${res.fetchedCount === 1 ? '' : 's'} back to ${formatWindowDate(res.oldestSyncedDate)}.`
            : `No additional messages found between ${formatWindowDate(res.windowStart)} and ${formatWindowDate(res.windowEnd)}.`,
      });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to load older history.' });
    } finally {
      setBackfilling(false);
    }
  };

  const handleToggleStar = async (msg: EmailMessage, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const nextStar = !msg.is_starred;
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, is_starred: nextStar } : m)));
    if (selectedMessage?.id === msg.id) {
      setSelectedMessage((prev) => (prev ? { ...prev, is_starred: nextStar } : prev));
    }
    try {
      await MailService.updateMessage(msg.id, { is_starred: nextStar });
      await loadMessages({ keepSelection: true });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to update star status.' });
      await loadMessages({ keepSelection: true });
    }
  };

  const handleArchiveToggle = async (msg: EmailMessage) => {
    const nextArchived = !msg.is_archived;
    try {
      await MailService.updateMessage(msg.id, {
        is_archived: nextArchived,
        folder: nextArchived ? 'archive' : 'inbox',
      });
      if (folder !== 'archive' && nextArchived) setSelectedId(null);
      if (folder === 'archive' && !nextArchived) setSelectedId(null);
      await loadMessages({ keepSelection: true });
      setStatusNotice({
        type: 'success',
        text: nextArchived ? 'Conversation archived.' : 'Moved back to Inbox.',
      });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to update message.' });
    }
  };

  const handleToggleRead = async (msg: EmailMessage) => {
    const nextRead = !msg.is_read;
    try {
      const updated = await MailService.updateMessage(msg.id, { is_read: nextRead });
      setSelectedMessage(updated);
      await loadMessages({ keepSelection: true });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to update read status.' });
    }
  };

  const handleTrashOrDelete = async (msg: EmailMessage, permanent = false) => {
    try {
      await MailService.deleteMessage(msg.id, permanent);
      setSelectedId(null);
      setSelectedMessage(null);
      await loadMessages();
      setStatusNotice({
        type: 'success',
        text: permanent || msg.folder === 'trash' || msg.folder === 'drafts'
          ? 'Message permanently deleted.'
          : 'Moved to Trash.',
      });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to delete message.' });
    }
  };

  const handleRestoreFromTrash = async (msg: EmailMessage) => {
    try {
      await MailService.updateMessage(msg.id, { is_trashed: false, folder: 'inbox' });
      setSelectedId(null);
      await loadMessages();
      setStatusNotice({ type: 'success', text: 'Restored to Inbox.' });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to restore message.' });
    }
  };

  const handleSaveLink = async (patch: {
    linked_case_id?: string;
    linked_case_label?: string;
    linked_mortgage_id?: string;
    linked_mortgage_collection?: LinkedMortgageCollection;
    linked_mortgage_label?: string;
  }) => {
    if (!selectedMessage) return;
    setSavingLink(true);
    try {
      const updated = await MailService.updateMessage(selectedMessage.id, patch);
      setSelectedMessage(updated);
      setMessages((prev) => prev.map((m) => (m.id === updated.id ? { ...m, ...patch } : m)));
      setStatusNotice({ type: 'success', text: 'Matter link updated.' });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to update matter link.' });
    } finally {
      setSavingLink(false);
    }
  };

  const openCompose = (mode: ComposeMode, src?: EmailMessage | null) => {
    if (!activeAccount) {
      openSettingsForNew();
      return;
    }
    setComposeMode(mode);
    setComposeSource(src || null);
    setComposeOpen(true);
  };

  const openSettingsForNew = () => {
    setAccountForm(EMPTY_ACCOUNT_FORM);
    setTestResult(null);
    setSettingsOpen(true);
  };

  const openSettingsForAccount = (acc: MailAccount) => {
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
    });
    setTestResult(null);
    setSettingsOpen(true);
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAccount(true);
    setTestResult(null);
    setStatusNotice(null);
    try {
      const saved = await MailService.saveAccount({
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
      });
      await loadAccounts();
      setActiveAccountId(saved.id);
      setAccountForm((prev) => ({ ...prev, id: saved.id, password: '' }));
      setStatusNotice({
        type: 'success',
        text: `Saved cPanel mailbox ${saved.email_address}. Credentials encrypted server-side.`,
      });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to save cPanel account.' });
    } finally {
      setSavingAccount(false);
    }
  };

  const handleTestAccount = async () => {
    if (!accountForm.id) {
      setStatusNotice({ type: 'error', text: 'Save the account first, then test connection.' });
      return;
    }
    setTestingAccount(true);
    setTestResult(null);
    try {
      const res = await MailService.testAccount(accountForm.id);
      setTestResult({ imap: res.imap, smtp: res.smtp });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Connection test failed.' });
    } finally {
      setTestingAccount(false);
    }
  };

  const handleDeleteAccount = async (id: string) => {
    try {
      await MailService.deleteAccount(id);
      setSettingsOpen(false);
      setSelectedId(null);
      await loadAccounts();
      setStatusNotice({ type: 'success', text: 'Mail account disconnected.' });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to remove account.' });
    }
  };

  const folderItems: Array<{
    id: MailFolder;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }> = [
    { id: 'inbox', label: 'Inbox', icon: Inbox, count: counts.inboxUnread > 0 ? counts.inboxUnread : undefined },
    { id: 'starred', label: 'Starred', icon: Star, count: counts.starred > 0 ? counts.starred : undefined },
    { id: 'sent', label: 'Sent', icon: Send },
    { id: 'drafts', label: 'Drafts', icon: FileEdit, count: counts.drafts > 0 ? counts.drafts : undefined },
    { id: 'archive', label: 'Archive', icon: Archive },
    { id: 'trash', label: 'Trash', icon: Trash2, count: counts.trash > 0 ? counts.trash : undefined },
  ];

  return (
    <div className="flex flex-col h-[calc(100vh-7.5rem)] min-h-[600px] bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
      {/* Top Workspace Strip */}
      <div className="px-4 py-2.5 bg-slate-50/90 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <Mail className="w-4 h-4 text-[#0070F2] shrink-0" />
            <h1 className="text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
              Firm Mail
            </h1>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">/</span>
            {accounts.length > 1 ? (
              <select
                value={activeAccount?.id || ''}
                onChange={(e) => {
                  setActiveAccountId(e.target.value);
                  setSelectedId(null);
                  setPage(1);
                }}
                className="text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                aria-label="Active mailbox"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.email_address}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-xs text-slate-600 dark:text-slate-400 truncate">
                {activeAccount ? activeAccount.email_address : 'No cPanel mailbox connected'}
              </span>
            )}
          </div>
          {activeAccount && (
            <div className="hidden xl:flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              <span aria-hidden="true">·</span>
              <span>
                Window: {activeAccount.oldest_synced_date ? `Since ${formatWindowDate(activeAccount.oldest_synced_date)}` : `Last ${activeAccount.sync_window_days || 90} days`}
              </span>
              {activeAccount.last_synced_at && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Last sync {formatShortMailDate(activeAccount.last_synced_at)}</span>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleSyncNow}
            disabled={syncing || !activeAccount}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin text-[#0070F2]' : ''}`} />
            <span>{syncing ? 'Syncing...' : 'Sync Now'}</span>
          </button>

          <button
            type="button"
            onClick={handleLoadOlderHistory}
            disabled={backfilling || !activeAccount}
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {backfilling ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0070F2]" /> : <History className="w-3.5 h-3.5" />}
            <span>{backfilling ? 'Loading...' : 'Load Older History'}</span>
          </button>

          <button
            type="button"
            onClick={() => (activeAccount ? openSettingsForAccount(activeAccount) : openSettingsForNew())}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Mailbox Settings</span>
          </button>
        </div>
      </div>

      {/* Inline Feedback Notice */}
      {statusNotice && (
        <div
          className={`px-4 py-2 border-b text-xs flex items-center justify-between gap-2 shrink-0 ${
            statusNotice.type === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300'
              : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {statusNotice.type === 'error' ? (
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="truncate">{statusNotice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="p-0.5 hover:opacity-75 cursor-pointer shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 3-Pane Gmail-Style Body */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Pane 1: Folder Rail */}
        <aside className="w-48 lg:w-56 border-r border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/60 flex flex-col shrink-0">
          <div className="p-3">
            <button
              type="button"
              onClick={() => openCompose('new')}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold shadow-xs transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Compose</span>
            </button>
          </div>

          <nav aria-label="Mail folders" className="flex-1 overflow-y-auto px-2 space-y-0.5">
            {folderItems.map((item) => {
              const Icon = item.icon;
              const isActive = folder === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setFolder(item.id);
                    setPage(1);
                    setSelectedId(null);
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#0070F2]/10 dark:bg-[#0070F2]/20 text-[#0057D2] dark:text-blue-300 font-semibold'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.count !== undefined && (
                    <span className="text-[11px] font-semibold tabular-nums text-slate-600 dark:text-slate-300">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Sync Window Footer */}
          <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-[11px] text-slate-500 dark:text-slate-400">
            <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300 font-medium">
              <ShieldCheck className="w-3.5 h-3.5 text-[#0070F2] shrink-0" />
              <span className="truncate">Super Admin Only</span>
            </div>
            {activeAccount ? (
              <div className="space-y-1 tabular-nums">
                <p className="truncate">
                  Synced since {formatWindowDate(activeAccount.oldest_synced_date)}
                </p>
                <button
                  type="button"
                  onClick={openSettingsForNew}
                  className="text-[#0070F2] dark:text-blue-400 hover:underline font-medium cursor-pointer"
                >
                  + Add cPanel Mailbox
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={openSettingsForNew}
                className="text-[#0070F2] dark:text-blue-400 hover:underline font-medium cursor-pointer"
              >
                Connect cPanel Mailbox
              </button>
            )}
          </div>
        </aside>

        {/* Pane 2: Searchable Thread List */}
        <section
          className={`w-full md:w-80 lg:w-[360px] border-r border-slate-200 dark:border-slate-800 flex flex-col shrink-0 bg-white dark:bg-slate-900 ${
            selectedId ? 'hidden md:flex' : 'flex'
          }`}
        >
          {/* Search Input */}
          <div className="p-2.5 border-b border-slate-200 dark:border-slate-800">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={`Search ${folder}...`}
                className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Message Rows */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
            {loadingAccounts ? (
              <div className="p-6 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Loading mailbox...</span>
              </div>
            ) : !activeAccount ? (
              <div className="p-6 text-center space-y-3">
                <Mail className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    Connect Your cPanel Mailbox
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    Add your cPanel IMAP and SMTP details to sync the last 90 days of correspondence, send emails, and link threads to cases or mortgages.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openSettingsForNew}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>Configure cPanel IMAP / SMTP</span>
                </button>
              </div>
            ) : loadingList && messages.length === 0 ? (
              <div className="p-4 space-y-3">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="space-y-1.5 animate-pulse">
                    <div className="h-3.5 bg-slate-100 dark:bg-slate-800 rounded w-2/3" />
                    <div className="h-3 bg-slate-100 dark:bg-slate-800 rounded w-full" />
                    <div className="h-2.5 bg-slate-100 dark:bg-slate-800 rounded w-4/5" />
                  </div>
                ))}
              </div>
            ) : messages.length === 0 ? (
              <div className="p-6 text-center space-y-2.5">
                <Inbox className="w-7 h-7 text-slate-300 dark:text-slate-700 mx-auto" />
                <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  {searchQuery ? `No emails matching "${searchQuery}"` : `No emails in ${folder}`}
                </p>
                {folder === 'inbox' && !searchQuery && (
                  <button
                    type="button"
                    onClick={handleSyncNow}
                    disabled={syncing}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                    <span>Sync Now (90-Day Window)</span>
                  </button>
                )}
              </div>
            ) : (
              messages.map((msg) => {
                const isSelected = selectedId === msg.id;
                const displaySender =
                  folder === 'sent' || folder === 'drafts'
                    ? `To: ${msg.to_addresses || '(No recipient)'}`
                    : msg.from_name || msg.from_email || 'Unknown';
                return (
                  <div
                    key={msg.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (msg.folder === 'drafts') {
                        void MailService.getMessage(msg.id).then(({ message }) => {
                          openCompose('draft', message);
                        });
                      } else {
                        setSelectedId(msg.id);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (msg.folder === 'drafts') {
                          void MailService.getMessage(msg.id).then(({ message }) => {
                            openCompose('draft', message);
                          });
                        } else {
                          setSelectedId(msg.id);
                        }
                      }
                    }}
                    className={`px-3.5 py-2.5 cursor-pointer transition-colors select-none ${
                      isSelected
                        ? 'bg-blue-50/90 dark:bg-blue-950/35'
                        : !msg.is_read
                          ? 'bg-slate-50/80 dark:bg-slate-800/35 hover:bg-slate-100/80 dark:hover:bg-slate-800/60'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <button
                          type="button"
                          onClick={(e) => void handleToggleStar(msg, e)}
                          className={`p-0.5 shrink-0 cursor-pointer ${
                            msg.is_starred
                              ? 'text-amber-500'
                              : 'text-slate-300 dark:text-slate-600 hover:text-amber-400'
                          }`}
                          aria-label={msg.is_starred ? 'Unstar message' : 'Star message'}
                        >
                          <Star className={`w-3.5 h-3.5 ${msg.is_starred ? 'fill-amber-400' : ''}`} />
                        </button>
                        <span
                          className={`text-xs truncate ${
                            !msg.is_read
                              ? 'font-bold text-slate-950 dark:text-white'
                              : 'font-medium text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {displaySender}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {msg.has_attachments && (
                          <Paperclip className="w-3 h-3 text-slate-400" aria-label="Has attachments" />
                        )}
                        <span className="text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                          {formatShortMailDate(msg.date_sent)}
                        </span>
                      </div>
                    </div>

                    <p
                      className={`text-xs truncate mt-0.5 pl-5 ${
                        !msg.is_read
                          ? 'font-semibold text-slate-900 dark:text-slate-100'
                          : 'text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {msg.subject || '(No Subject)'}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5 pl-5">
                      {msg.snippet || 'No preview available'}
                    </p>

                    {(msg.linked_case_label || msg.linked_mortgage_label) && (
                      <div className="mt-1 pl-5 flex items-center gap-2 text-[11px] text-[#0057D2] dark:text-blue-400 truncate">
                        {msg.linked_case_label && (
                          <span className="inline-flex items-center gap-1 truncate">
                            <Briefcase className="w-3 h-3 shrink-0" />
                            <span className="truncate">{msg.linked_case_label}</span>
                          </span>
                        )}
                        {msg.linked_mortgage_label && (
                          <span className="inline-flex items-center gap-1 truncate">
                            <Landmark className="w-3 h-3 shrink-0" />
                            <span className="truncate">{msg.linked_mortgage_label}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* List Pagination / Backfill Footer */}
          {activeAccount && (
            <div className="px-3 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
              <span>
                {totalItems} item{totalItems === 1 ? '' : 's'}
                {totalPages > 1 ? ` · Page ${page}/${totalPages}` : ''}
              </span>
              <div className="flex items-center gap-1">
                {totalPages > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      aria-label="Previous page"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      aria-label="Next page"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Pane 3: Reading Pane */}
        <main
          className={`flex-1 min-w-0 flex flex-col bg-white dark:bg-slate-900 overflow-hidden ${
            selectedId ? 'flex' : 'hidden md:flex'
          }`}
        >
          {!selectedId ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-slate-500 dark:text-slate-400 space-y-2">
              <MailOpen className="w-9 h-9 text-slate-300 dark:text-slate-700" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                Select a conversation to read
              </p>
              <p className="text-xs max-w-sm">
                Messages synced from cPanel appear here with attachments, reply threading, and optional links to firm cases or mortgages.
              </p>
            </div>
          ) : loadingDetail ? (
            <div className="flex-1 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-[#0070F2]" />
              <span>Loading conversation...</span>
            </div>
          ) : !selectedMessage ? (
            <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
              Message unavailable.
            </div>
          ) : (
            <>
              {/* Reading Pane Action Toolbar */}
              <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    className="md:hidden inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Back</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => openCompose('reply', selectedMessage)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Reply className="w-3.5 h-3.5" />
                    <span>Reply</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openCompose('reply_all', selectedMessage)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ReplyAll className="w-3.5 h-3.5" />
                    <span>Reply All</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openCompose('forward', selectedMessage)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Forward className="w-3.5 h-3.5" />
                    <span>Forward</span>
                  </button>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setLinkModalOpen((v) => !v)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      linkModalOpen || selectedMessage.linked_case_id || selectedMessage.linked_mortgage_id
                        ? 'border-[#0070F2] text-[#0070F2] dark:text-blue-400 bg-blue-50/70 dark:bg-blue-950/30'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    <span>Link Matter</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleStar(selectedMessage)}
                    className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    title={selectedMessage.is_starred ? 'Unstar' : 'Star'}
                  >
                    <Star
                      className={`w-4 h-4 ${selectedMessage.is_starred ? 'text-amber-500 fill-amber-400' : ''}`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleRead(selectedMessage)}
                    className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    title={selectedMessage.is_read ? 'Mark as unread' : 'Mark as read'}
                  >
                    <MailOpen className="w-4 h-4" />
                  </button>
                  {selectedMessage.folder === 'trash' ? (
                    <button
                      type="button"
                      onClick={() => void handleRestoreFromTrash(selectedMessage)}
                      className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                      title="Restore to Inbox"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleArchiveToggle(selectedMessage)}
                      className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                      title={selectedMessage.is_archived ? 'Move to Inbox' : 'Archive'}
                    >
                      <Archive className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleTrashOrDelete(selectedMessage, selectedMessage.folder === 'trash')}
                    className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-600 hover:text-rose-600 dark:text-slate-300 dark:hover:text-rose-400 cursor-pointer"
                    title={selectedMessage.folder === 'trash' ? 'Delete permanently' : 'Move to Trash'}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Scrollable Message Content */}
              <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
                {/* Inline Link Matter Drawer */}
                {linkModalOpen && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Link Email to Case or Mortgage File
                      </span>
                      <button
                        type="button"
                        onClick={() => setLinkModalOpen(false)}
                        className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                    <input
                      type="text"
                      value={linkSearch}
                      onChange={(e) => setLinkSearch(e.target.value)}
                      placeholder="Search case number, borrower, PRN, RIM..."
                      className="w-full px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                    {loadingLinkTargets ? (
                      <div className="flex items-center gap-2 text-xs text-slate-500 py-2">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Searching cases and mortgages...</span>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 max-h-52 overflow-y-auto">
                        <div>
                          <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
                            Cases ({linkTargets.cases.length})
                          </p>
                          <div className="space-y-1">
                            {linkTargets.cases.length === 0 ? (
                              <p className="text-xs text-slate-400">No matching cases.</p>
                            ) : (
                              linkTargets.cases.slice(0, 10).map((c) => (
                                <button
                                  key={c.id}
                                  type="button"
                                  disabled={savingLink}
                                  onClick={() =>
                                    void handleSaveLink({
                                      linked_case_id: c.id,
                                      linked_case_label: c.label,
                                    })
                                  }
                                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                                    selectedMessage.linked_case_id === c.id
                                      ? 'bg-[#0070F2] text-white'
                                      : 'hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200'
                                  }`}
                                >
                                  <div className="font-medium truncate">{c.label}</div>
                                  <div
                                    className={`text-[11px] truncate ${
                                      selectedMessage.linked_case_id === c.id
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
                          <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
                            Mortgages — FTB, OPB &amp; Centenary ({linkTargets.mortgages.length})
                          </p>
                          <div className="space-y-1">
                            {linkTargets.mortgages.length === 0 ? (
                              <p className="text-xs text-slate-400">No matching mortgages.</p>
                            ) : (
                              linkTargets.mortgages.slice(0, 10).map((m) => (
                                <button
                                  key={`${m.collection}:${m.id}`}
                                  type="button"
                                  disabled={savingLink}
                                  onClick={() =>
                                    void handleSaveLink({
                                      linked_mortgage_id: m.id,
                                      linked_mortgage_collection: m.collection,
                                      linked_mortgage_label: m.label,
                                    })
                                  }
                                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                                    selectedMessage.linked_mortgage_id === m.id
                                      ? 'bg-[#0070F2] text-white'
                                      : 'hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200'
                                  }`}
                                >
                                  <div className="font-medium truncate">{m.label}</div>
                                  <div
                                    className={`text-[11px] truncate ${
                                      selectedMessage.linked_mortgage_id === m.id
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

                {/* Subject & Metadata Header */}
                <div className="space-y-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                  <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                    {selectedMessage.subject || '(No Subject)'}
                  </h2>

                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-0.5 text-xs min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {selectedMessage.from_name || selectedMessage.from_email}
                        </span>
                        {selectedMessage.from_email && (
                          <span className="text-slate-500 dark:text-slate-400">
                            &lt;{selectedMessage.from_email}&gt;
                          </span>
                        )}
                      </div>
                      <p className="text-slate-500 dark:text-slate-400 break-words">
                        To: {selectedMessage.to_addresses || '—'}
                      </p>
                      {selectedMessage.cc_addresses && (
                        <p className="text-slate-500 dark:text-slate-400 break-words">
                          Cc: {selectedMessage.cc_addresses}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {formatFullMailDate(selectedMessage.date_sent)}
                      </span>
                      {selectedMessage.html_body && selectedMessage.text_body && (
                        <button
                          type="button"
                          onClick={() => setViewPlainText((v) => !v)}
                          className="text-[11px] font-medium text-[#0070F2] dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          {viewPlainText ? 'View formatted HTML' : 'View plain text'}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Linked Case / Mortgage Metadata */}
                  {(selectedMessage.linked_case_id || selectedMessage.linked_mortgage_id) && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-xs">
                      {selectedMessage.linked_case_id && (
                        <div className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                          <Briefcase className="w-3.5 h-3.5 text-[#0070F2]" />
                          <span>
                            Linked Case:{' '}
                            <strong className="font-semibold">
                              {selectedMessage.linked_case_label || selectedMessage.linked_case_id}
                            </strong>
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void handleSaveLink({ linked_case_id: '', linked_case_label: '' })
                            }
                            className="text-slate-400 hover:text-rose-600 cursor-pointer"
                            title="Unlink case"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                      {selectedMessage.linked_mortgage_id && (
                        <div className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                          <Landmark className="w-3.5 h-3.5 text-[#0070F2]" />
                          <span>
                            Linked Mortgage:{' '}
                            <strong className="font-semibold">
                              {selectedMessage.linked_mortgage_label || selectedMessage.linked_mortgage_id}
                            </strong>
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void handleSaveLink({
                                linked_mortgage_id: '',
                                linked_mortgage_collection: '',
                                linked_mortgage_label: '',
                              })
                            }
                            className="text-slate-400 hover:text-rose-600 cursor-pointer"
                            title="Unlink mortgage"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Attachments */}
                {selectedMessage.attachments_json && selectedMessage.attachments_json.length > 0 && (
                  <div className="space-y-2 pb-4 border-b border-slate-200 dark:border-slate-800">
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Attachments ({selectedMessage.attachments_json.length})
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {selectedMessage.attachments_json.map((att) => (
                        <button
                          key={`${att.index}-${att.filename}`}
                          type="button"
                          onClick={() =>
                            void MailService.downloadAttachment(
                              selectedMessage.id,
                              att.index,
                              att.filename
                            ).catch((err: any) =>
                              setStatusNotice({
                                type: 'error',
                                text: err?.message || 'Attachment download failed.',
                              })
                            )
                          }
                          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs text-slate-800 dark:text-slate-200 transition-colors cursor-pointer"
                        >
                          <Paperclip className="w-3.5 h-3.5 text-[#0070F2] shrink-0" />
                          <span className="max-w-[200px] truncate font-medium">{att.filename}</span>
                          <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                            {formatBytesCompact(att.size)}
                          </span>
                          <Download className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Email Body (Sandboxed Iframe for HTML or Plain Text) */}
                <div>
                  {selectedMessage.html_body && !viewPlainText ? (
                    <iframe
                      title={`Email content: ${selectedMessage.subject}`}
                      sandbox="allow-popups allow-popups-to-escape-sandbox"
                      srcDoc={buildSandboxedEmailDocument(selectedMessage.html_body, isDark)}
                      className="w-full min-h-[340px] border-0 rounded-lg bg-white dark:bg-slate-900"
                    />
                  ) : (
                    <pre className="whitespace-pre-wrap font-sans text-sm text-slate-800 dark:text-slate-200 leading-relaxed break-words">
                      {selectedMessage.text_body || selectedMessage.snippet || '(Empty message body)'}
                    </pre>
                  )}
                </div>

                {/* Prior Thread Messages */}
                {threadMessages.length > 0 && (
                  <div className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-3">
                    <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                      Earlier in this thread ({threadMessages.length})
                    </p>
                    <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      {threadMessages.map((tm) => (
                        <div key={tm.id} className="p-3.5 bg-slate-50/50 dark:bg-slate-950/50 space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                              {tm.from_name || tm.from_email}
                            </span>
                            <span className="text-[11px] tabular-nums text-slate-500 shrink-0">
                              {formatFullMailDate(tm.date_sent)}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap line-clamp-4">
                            {tm.text_body || tm.snippet}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </main>
      </div>

      {/* Compose / Reply / Forward Modal */}
      <ComposeMailModal
        isOpen={composeOpen}
        mode={composeMode}
        accounts={accounts}
        activeAccountId={activeAccount?.id}
        sourceMessage={composeSource}
        onClose={() => setComposeOpen(false)}
        onSent={() => {
          setComposeOpen(false);
          setStatusNotice({ type: 'success', text: 'Email sent and synced to Sent folder.' });
          void loadMessages({ keepSelection: true });
        }}
        onDraftSaved={() => {
          setStatusNotice({ type: 'success', text: 'Draft saved.' });
          void loadMessages({ keepSelection: true });
        }}
      />

      {/* cPanel Mailbox Settings Modal */}
      {settingsOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="cPanel Mailbox Settings"
        >
          <div className="w-full max-w-xl max-h-[90vh] flex flex-col rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {accountForm.id ? 'cPanel Mailbox Settings' : 'Connect cPanel Mailbox'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Passwords are encrypted server-side with AES-256-GCM and never returned to the browser.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Close settings"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAccount} className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={accountForm.email_address}
                    onChange={(e) => {
                      const val = e.target.value;
                      setAccountForm((prev) => ({
                        ...prev,
                        email_address: val,
                        username: prev.username === prev.email_address ? val : prev.username,
                      }));
                    }}
                    placeholder="info@mkadvocates.ug"
                    className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Display Name
                  </label>
                  <input
                    type="text"
                    value={accountForm.display_name}
                    onChange={(e) => setAccountForm((prev) => ({ ...prev, display_name: e.target.value }))}
                    placeholder="MK Advocates Chambers"
                    className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    cPanel Username
                  </label>
                  <input
                    type="text"
                    required
                    value={accountForm.username}
                    onChange={(e) => setAccountForm((prev) => ({ ...prev, username: e.target.value }))}
                    placeholder="info@mkadvocates.ug"
                    className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Mailbox Password {accountForm.id ? '(leave blank to keep)' : ''}
                  </label>
                  <input
                    type="password"
                    required={!accountForm.id}
                    value={accountForm.password}
                    onChange={(e) => setAccountForm((prev) => ({ ...prev, password: e.target.value }))}
                    placeholder={accountForm.id ? '••••••••••••' : 'Enter cPanel email password'}
                    className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-6">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    IMAP Server (Incoming)
                  </label>
                  <input
                    type="text"
                    required
                    value={accountForm.imap_host}
                    onChange={(e) => setAccountForm((prev) => ({ ...prev, imap_host: e.target.value }))}
                    placeholder="mail.mkadvocates.ug"
                    className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    IMAP Port
                  </label>
                  <input
                    type="number"
                    value={accountForm.imap_port}
                    onChange={(e) =>
                      setAccountForm((prev) => ({ ...prev, imap_port: Number(e.target.value) || 993 }))
                    }
                    className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                  />
                </div>
                <div className="sm:col-span-3 flex items-end pb-2">
                  <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={accountForm.imap_secure}
                      onChange={(e) => setAccountForm((prev) => ({ ...prev, imap_secure: e.target.checked }))}
                      className="rounded border-slate-300 text-[#0070F2]"
                    />
                    <span>SSL/TLS</span>
                  </label>
                </div>

                <div className="sm:col-span-6">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    SMTP Server (Outgoing)
                  </label>
                  <input
                    type="text"
                    required
                    value={accountForm.smtp_host}
                    onChange={(e) => setAccountForm((prev) => ({ ...prev, smtp_host: e.target.value }))}
                    placeholder="mail.mkadvocates.ug"
                    className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    SMTP Port
                  </label>
                  <input
                    type="number"
                    value={accountForm.smtp_port}
                    onChange={(e) =>
                      setAccountForm((prev) => ({ ...prev, smtp_port: Number(e.target.value) || 465 }))
                    }
                    className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                  />
                </div>
                <div className="sm:col-span-3 flex items-end pb-2">
                  <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={accountForm.smtp_secure}
                      onChange={(e) => setAccountForm((prev) => ({ ...prev, smtp_secure: e.target.checked }))}
                      className="rounded border-slate-300 text-[#0070F2]"
                    />
                    <span>SSL (465)</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Initial Sync Window (Days)
                  </label>
                  <input
                    type="number"
                    min={7}
                    max={365}
                    value={accountForm.sync_window_days}
                    onChange={(e) =>
                      setAccountForm((prev) => ({ ...prev, sync_window_days: Number(e.target.value) || 90 }))
                    }
                    className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                  />
                </div>
              </div>

              {testResult && (
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5">
                  <div className="flex items-center gap-2">
                    {testResult.imap.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                    )}
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      IMAP: {testResult.imap.ok ? 'Connected' : testResult.imap.error || 'Failed'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {testResult.smtp.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                    )}
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      SMTP: {testResult.smtp.ok ? 'Verified' : testResult.smtp.error || 'Failed'}
                    </span>
                  </div>
                </div>
              )}

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={savingAccount}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-60 text-white font-semibold transition-colors cursor-pointer"
                  >
                    {savingAccount && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Save Mailbox</span>
                  </button>
                  {accountForm.id && (
                    <button
                      type="button"
                      onClick={handleTestAccount}
                      disabled={testingAccount}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                    >
                      {testingAccount && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Test IMAP &amp; SMTP</span>
                    </button>
                  )}
                </div>
                {accountForm.id && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteAccount(accountForm.id!)}
                    className="text-rose-600 dark:text-rose-400 hover:underline font-medium cursor-pointer"
                  >
                    Disconnect Mailbox
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default MailWorkspace;
