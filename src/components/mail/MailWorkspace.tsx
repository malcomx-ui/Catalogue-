import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Mail,
  Inbox,
  Star,
  Flag,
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
  Clock,
  FolderInput,
  PenLine,
  Keyboard,
  CheckSquare,
  Square,
  CalendarClock,
  MessagesSquare,
  Menu,
  Database,
  ExternalLink,
  KeyRound,
} from 'lucide-react';
import { pb } from '../../lib/pocketbase';
import {
  MailService,
  buildSandboxedEmailDocument,
  formatBytesCompact,
  type BulkMailAction,
  type EmailMessage,
  type LinkedMortgageCollection,
  type MailAccount,
  type MailFolder,
  type MailFolderCounts,
  type MailLinkTargetsResponse,
  type MailStorageStatus,
} from '../../services/mailService';
import { ComposeMailModal, type ComposeMode } from './ComposeMailModal';
import { MailSettingsDrawer, type MailSettingsTab } from './MailSettingsDrawer';

const DEFAULT_COUNTS: MailFolderCounts = {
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

const FOLDER_LABELS: Record<MailFolder, string> = {
  inbox: 'Inbox',
  unread: 'Unread',
  starred: 'Starred',
  flagged: 'Flagged',
  attachments: 'Attachments',
  linked: 'Linked Matters',
  snoozed: 'Snoozed',
  scheduled: 'Scheduled',
  sent: 'Sent',
  drafts: 'Drafts',
  archive: 'Archive',
  trash: 'Trash',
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

function buildSnoozePresets(): Array<{ label: string; subtitle: string; iso: string }> {
  const now = new Date();
  const laterToday = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  laterToday.setMinutes(0, 0, 0);

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 30, 0, 0);

  const nextWeek = new Date(now);
  const daysToMon = ((8 - nextWeek.getDay()) % 7) || 7;
  nextWeek.setDate(nextWeek.getDate() + daysToMon);
  nextWeek.setHours(8, 30, 0, 0);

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
    { label: 'Later Today (+3h)', subtitle: fmt(laterToday), iso: laterToday.toISOString() },
    { label: 'Tomorrow Morning', subtitle: fmt(tomorrow), iso: tomorrow.toISOString() },
    { label: 'Next Monday', subtitle: fmt(nextWeek), iso: nextWeek.toISOString() },
  ];
}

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

  // Collapsible Folders, Smart Views & Settings Drawer state (desktop + mobile)
  const [foldersDrawerOpen, setFoldersDrawerOpen] = useState<boolean>(false);

  // Bulk Triage State
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState<boolean>(false);
  const [showBulkSnooze, setShowBulkSnooze] = useState<boolean>(false);
  const [showBulkMove, setShowBulkMove] = useState<boolean>(false);

  // Single-message popovers in reading pane
  const [showDetailSnooze, setShowDetailSnooze] = useState<boolean>(false);
  const [showDetailMove, setShowDetailMove] = useState<boolean>(false);
  const [showShortcuts, setShowShortcuts] = useState<boolean>(false);
  const [scheduledActionBusy, setScheduledActionBusy] = useState<boolean>(false);

  const [syncing, setSyncing] = useState<boolean>(false);
  const [backfilling, setBackfilling] = useState<boolean>(false);
  const [statusNotice, setStatusNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Compose Modal State
  const [composeOpen, setComposeOpen] = useState<boolean>(false);
  const [composeMode, setComposeMode] = useState<ComposeMode>('new');
  const [composeSource, setComposeSource] = useState<EmailMessage | null>(null);

  // Mail Settings & E-Signature Drawer State
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<MailSettingsTab>('signature');

  // PocketBase Storage Diagnostics State
  const [storageStatus, setStorageStatus] = useState<MailStorageStatus | null>(null);
  const [bootstrappingStorage, setBootstrappingStorage] = useState<boolean>(false);

  // Link Matter Popover inside Reading Pane
  const [linkModalOpen, setLinkModalOpen] = useState<boolean>(false);
  const [linkSearch, setLinkSearch] = useState<string>('');
  const [linkTargets, setLinkTargets] = useState<MailLinkTargetsResponse>({ cases: [], mortgages: [] });
  const [loadingLinkTargets, setLoadingLinkTargets] = useState<boolean>(false);
  const [savingLink, setSavingLink] = useState<boolean>(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const isDark =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

  const activeAccount = useMemo(
    () =>
      accounts.find((a) => a.id === activeAccountId) ||
      accounts.find((a) => a.is_default_account) ||
      accounts[0] ||
      null,
    [accounts, activeAccountId]
  );

  const loadAccounts = useCallback(async () => {
    setLoadingAccounts(true);
    try {
      const res = await MailService.listAccountsWithMeta();
      const list = res.accounts;
      if (res.storage) {
        setStorageStatus(res.storage);
      }
      setAccounts(list);
      setActiveAccountId((prev) => {
        if (prev && list.some((a) => a.id === prev)) return prev;
        const def = list.find((a) => a.is_default_account);
        return def?.id || list[0]?.id || '';
      });
    } catch (err: any) {
      if (err?.storage) {
        setStorageStatus(err.storage as MailStorageStatus);
      }
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to load mail accounts.' });
    } finally {
      setLoadingAccounts(false);
    }
  }, []);

  const handleBootstrapStorage = useCallback(async () => {
    setBootstrappingStorage(true);
    setStatusNotice(null);
    try {
      const res = await MailService.bootstrapStorage();
      setStorageStatus(res.storage);
      if (res.success && res.ready && res.storage.backend === 'pocketbase') {
        const createdParts: string[] = [];
        if (res.bootstrapResult?.mailAccounts?.created) createdParts.push('created mail_accounts');
        if (res.bootstrapResult?.emailMessages?.created) createdParts.push('created email_messages');
        const addedFieldsCount =
          (res.bootstrapResult?.mailAccounts?.addedFields?.length || 0) +
          (res.bootstrapResult?.emailMessages?.addedFields?.length || 0);
        const addedIndexesCount =
          (res.bootstrapResult?.mailAccounts?.addedIndexes?.length || 0) +
          (res.bootstrapResult?.emailMessages?.addedIndexes?.length || 0);
        const summary =
          createdParts.length > 0
            ? `Provisioned PocketBase mail storage (${createdParts.join(' & ')}).`
            : addedFieldsCount > 0 || addedIndexesCount > 0
              ? `Synced PocketBase mail schema (+${addedFieldsCount} fields, +${addedIndexesCount} indexes).`
              : 'PocketBase mail collections, indexes, and Super Admin rules are up to date.';
        setStatusNotice({ type: 'success', text: summary });
        await loadAccounts();
      } else {
        setStatusNotice({
          type: 'error',
          text:
            res.error ||
            res.superuserError ||
            res.storage.message ||
            'Could not auto-provision PocketBase collections. Open Mail Settings to copy the schema JSON.',
        });
      }
    } catch (err: any) {
      setStatusNotice({
        type: 'error',
        text: err?.message || 'Failed to bootstrap PocketBase mail collections.',
      });
    } finally {
      setBootstrappingStorage(false);
    }
  }, [loadAccounts]);

  const loadMessages = useCallback(
    async (opts?: { keepSelection?: boolean }) => {
      if (!activeAccount?.id) {
        setMessages([]);
        setCounts(DEFAULT_COUNTS);
        setTotalItems(0);
        setTotalPages(1);
        setCheckedIds(new Set());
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
        setCheckedIds((prev) => {
          if (prev.size === 0) return prev;
          const validIds = new Set(res.items.map((m) => m.id));
          const next = new Set<string>();
          prev.forEach((id) => {
            if (validIds.has(id)) next.add(id);
          });
          return next;
        });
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

  // Reload saved PocketBase accounts automatically if auth hydrates or refreshes after page reload
  useEffect(() => {
    const unsubscribe = pb.authStore.onChange((token) => {
      if (token) {
        void loadAccounts();
      }
    });
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [loadAccounts]);

  useEffect(() => {
    void loadMessages({ keepSelection: true });
  }, [loadMessages]);

  // Debounced search
  useEffect(() => {
    const t = window.setTimeout(() => {
      setPage(1);
      setSearchQuery(searchInput.trim());
    }, 200);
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
    setShowDetailSnooze(false);
    setShowDetailMove(false);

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
                unread: Math.max(0, prev.unread - 1),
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

  // Load link targets when Link Matter popover opens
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

  const openSettings = (tab: MailSettingsTab = 'signature') => {
    setFoldersDrawerOpen(false);
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  };

  const openCompose = useCallback(
    (mode: ComposeMode, src?: EmailMessage | null) => {
      setFoldersDrawerOpen(false);
      if (!activeAccount) {
        setSettingsInitialTab('accounts');
        setSettingsOpen(true);
        return;
      }
      setComposeMode(mode);
      setComposeSource(src || null);
      setComposeOpen(true);
    },
    [activeAccount]
  );

  const handleSelectFolder = (nextFolder: MailFolder) => {
    setFolder(nextFolder);
    setPage(1);
    setSelectedId(null);
    setCheckedIds(new Set());
    setFoldersDrawerOpen(false);
  };

  const handleToggleStar = useCallback(
    async (msg: EmailMessage, e?: React.MouseEvent) => {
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
    },
    [loadMessages, selectedMessage?.id]
  );

  const handleToggleFlag = useCallback(
    async (msg: EmailMessage, e?: React.MouseEvent) => {
      e?.stopPropagation();
      const nextFlag = !msg.is_flagged;
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, is_flagged: nextFlag } : m)));
      if (selectedMessage?.id === msg.id) {
        setSelectedMessage((prev) => (prev ? { ...prev, is_flagged: nextFlag } : prev));
      }
      try {
        await MailService.updateMessage(msg.id, { is_flagged: nextFlag });
        await loadMessages({ keepSelection: true });
      } catch (err: any) {
        setStatusNotice({ type: 'error', text: err?.message || 'Failed to update flag status.' });
        await loadMessages({ keepSelection: true });
      }
    },
    [loadMessages, selectedMessage?.id]
  );

  const handleArchiveToggle = useCallback(
    async (msg: EmailMessage) => {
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
    },
    [folder, loadMessages]
  );

  // Lark-style Keyboard Navigation & Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (composeOpen || settingsOpen) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === '/' && !isEditable && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (e.key === 'Escape') {
        if (foldersDrawerOpen) {
          setFoldersDrawerOpen(false);
          return;
        }
        if (showShortcuts) {
          setShowShortcuts(false);
          return;
        }
        if (showBulkSnooze || showBulkMove || showDetailSnooze || showDetailMove || linkModalOpen) {
          setShowBulkSnooze(false);
          setShowBulkMove(false);
          setShowDetailSnooze(false);
          setShowDetailMove(false);
          setLinkModalOpen(false);
          return;
        }
        if (isEditable && target === searchInputRef.current) {
          setSearchInput('');
          searchInputRef.current?.blur();
          return;
        }
        if (checkedIds.size > 0) {
          setCheckedIds(new Set());
          return;
        }
        return;
      }

      if (isEditable || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'c') {
        e.preventDefault();
        openCompose('new');
      } else if (e.key === '?') {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      } else if ((e.key === 'j' || e.key === 'ArrowDown') && messages.length > 0) {
        e.preventDefault();
        const idx = selectedId ? messages.findIndex((m) => m.id === selectedId) : -1;
        const nextIdx = Math.min(messages.length - 1, idx + 1);
        if (messages[nextIdx]) setSelectedId(messages[nextIdx].id);
      } else if ((e.key === 'k' || e.key === 'ArrowUp') && messages.length > 0) {
        e.preventDefault();
        const idx = selectedId ? messages.findIndex((m) => m.id === selectedId) : messages.length;
        const prevIdx = Math.max(0, idx - 1);
        if (messages[prevIdx]) setSelectedId(messages[prevIdx].id);
      } else if (e.key === 'r' && selectedMessage) {
        e.preventDefault();
        openCompose('reply', selectedMessage);
      } else if (e.key === 'e' && selectedMessage) {
        e.preventDefault();
        void handleArchiveToggle(selectedMessage);
      } else if (e.key === 's' && selectedMessage) {
        e.preventDefault();
        void handleToggleStar(selectedMessage);
      } else if (e.key === 'f' && selectedMessage) {
        e.preventDefault();
        void handleToggleFlag(selectedMessage);
      } else if (e.key === 'x' && selectedId) {
        e.preventDefault();
        setCheckedIds((prev) => {
          const next = new Set(prev);
          if (next.has(selectedId)) next.delete(selectedId);
          else next.add(selectedId);
          return next;
        });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    composeOpen,
    settingsOpen,
    foldersDrawerOpen,
    showShortcuts,
    showBulkSnooze,
    showBulkMove,
    showDetailSnooze,
    showDetailMove,
    linkModalOpen,
    checkedIds.size,
    messages,
    selectedId,
    selectedMessage,
    openCompose,
    handleArchiveToggle,
    handleToggleStar,
    handleToggleFlag,
  ]);

  const handleSyncNow = async () => {
    if (!activeAccount?.id) {
      openSettings('accounts');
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
        type: res.failedPersistCount ? 'error' : 'success',
        text: res.failedPersistCount
          ? `Synced ${res.fetchedCount} messages, but ${res.failedPersistCount} could not be saved to PocketBase.`
          : res.fetchedCount > 0
            ? `Synced ${res.fetchedCount} new message${res.fetchedCount === 1 ? '' : 's'} (${res.skippedDuplicates} duplicates skipped).`
            : `Mailbox up to date (${res.skippedDuplicates} already synced).`,
      });
    } catch (err: any) {
      if (err?.storage) {
        setStorageStatus(err.storage as MailStorageStatus);
      }
      setStatusNotice({ type: 'error', text: err?.message || 'IMAP sync failed.' });
    } finally {
      setSyncing(false);
    }
  };

  const handleLoadOlderHistory = async () => {
    if (!activeAccount?.id) return;
    setBackfilling(true);
    setStatusNotice(null);
    setFoldersDrawerOpen(false);
    try {
      const res = await MailService.loadOlderHistory(activeAccount.id, 90);
      if (res.account) {
        setAccounts((prev) => prev.map((a) => (a.id === res.account!.id ? res.account! : a)));
      }
      await loadMessages({ keepSelection: true });
      setStatusNotice({
        type: res.failedPersistCount ? 'error' : 'success',
        text: res.failedPersistCount
          ? `Loaded ${res.fetchedCount} older messages, but ${res.failedPersistCount} could not be saved to PocketBase.`
          : res.fetchedCount > 0
            ? `Loaded ${res.fetchedCount} older message${res.fetchedCount === 1 ? '' : 's'} back to ${formatWindowDate(res.oldestSyncedDate)}.`
            : `No additional messages found between ${formatWindowDate(res.windowStart)} and ${formatWindowDate(res.windowEnd)}.`,
      });
    } catch (err: any) {
      if (err?.storage) {
        setStorageStatus(err.storage as MailStorageStatus);
      }
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to load older history.' });
    } finally {
      setBackfilling(false);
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

  const handleSnoozeSingle = async (msg: EmailMessage, snoozedUntilIso: string) => {
    setShowDetailSnooze(false);
    try {
      const updated = await MailService.updateMessage(msg.id, { snoozed_until: snoozedUntilIso });
      setSelectedMessage(updated);
      if (snoozedUntilIso && folder === 'inbox') setSelectedId(null);
      if (!snoozedUntilIso && folder === 'snoozed') setSelectedId(null);
      await loadMessages({ keepSelection: true });
      setStatusNotice({
        type: 'success',
        text: snoozedUntilIso
          ? `Snoozed for follow-up until ${formatFullMailDate(snoozedUntilIso)}.`
          : 'Snooze cleared and returned to Inbox.',
      });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to update snooze.' });
    }
  };

  const handleMoveSingle = async (msg: EmailMessage, targetFolder: 'inbox' | 'archive' | 'trash') => {
    setShowDetailMove(false);
    try {
      await MailService.updateMessage(msg.id, {
        folder: targetFolder,
        is_archived: targetFolder === 'archive',
        is_trashed: targetFolder === 'trash',
      });
      setSelectedId(null);
      await loadMessages();
      setStatusNotice({
        type: 'success',
        text: `Moved conversation to ${FOLDER_LABELS[targetFolder]}.`,
      });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to move message.' });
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
        text:
          permanent || msg.folder === 'trash' || msg.folder === 'drafts'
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

  const handleSendScheduledNow = async (msg: EmailMessage) => {
    setScheduledActionBusy(true);
    try {
      await MailService.sendScheduledNow(msg.id);
      setSelectedId(null);
      await loadMessages();
      setStatusNotice({ type: 'success', text: `Sent "${msg.subject}" immediately via cPanel SMTP.` });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to send scheduled email.' });
    } finally {
      setScheduledActionBusy(false);
    }
  };

  const handleCancelScheduled = async (msg: EmailMessage) => {
    setScheduledActionBusy(true);
    try {
      const { draft } = await MailService.cancelScheduled(msg.id);
      setSelectedId(null);
      await loadMessages();
      setStatusNotice({ type: 'success', text: 'Schedule cancelled. Opened as editable draft.' });
      openCompose('draft', draft);
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Failed to cancel scheduled send.' });
    } finally {
      setScheduledActionBusy(false);
    }
  };

  const handleBulkAction = async (
    action: BulkMailAction,
    extra?: { folder?: 'inbox' | 'archive' | 'trash'; snoozed_until?: string }
  ) => {
    const ids = Array.from(checkedIds);
    if (ids.length === 0) return;
    setBulkBusy(true);
    setShowBulkSnooze(false);
    setShowBulkMove(false);
    try {
      const { updatedCount } = await MailService.bulkAction({
        ids,
        action,
        ...extra,
      });
      setCheckedIds(new Set());
      if (
        selectedId &&
        ids.includes(selectedId) &&
        ['archive', 'delete', 'permanent_delete', 'move', 'snooze'].includes(action)
      ) {
        setSelectedId(null);
      }
      await loadMessages({ keepSelection: true });
      const labels: Record<BulkMailAction, string> = {
        mark_read: 'marked as read',
        mark_unread: 'marked as unread',
        star: 'starred',
        unstar: 'unstarred',
        flag: 'flagged for follow-up',
        unflag: 'unflagged',
        archive: 'archived',
        unarchive: 'moved to Inbox',
        snooze: 'snoozed for follow-up',
        unsnooze: 'returned to Inbox',
        move: `moved to ${extra?.folder ? FOLDER_LABELS[extra.folder] : 'folder'}`,
        delete: 'moved to Trash',
        permanent_delete: 'permanently deleted',
      };
      setStatusNotice({
        type: 'success',
        text: `${updatedCount} conversation${updatedCount === 1 ? '' : 's'} ${labels[action]}.`,
      });
    } catch (err: any) {
      setStatusNotice({ type: 'error', text: err?.message || 'Bulk action failed.' });
    } finally {
      setBulkBusy(false);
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

  const toggleRowCheck = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (messages.length === 0) return;
    if (checkedIds.size === messages.length) {
      setCheckedIds(new Set());
    } else {
      setCheckedIds(new Set(messages.map((m) => m.id)));
    }
  };

  const toggleSearchOperator = (token: string) => {
    setSearchInput((prev) => {
      const parts = prev.trim().split(/\s+/).filter(Boolean);
      const exists = parts.some((p) => p.toLowerCase() === token.toLowerCase());
      if (exists) {
        return parts.filter((p) => p.toLowerCase() !== token.toLowerCase()).join(' ');
      }
      return [...parts, token].join(' ');
    });
    searchInputRef.current?.focus();
  };

  const snoozePresets = useMemo(() => buildSnoozePresets(), []);

  const smartViewItems: Array<{
    id: MailFolder;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }> = [
    { id: 'unread', label: 'Unread', icon: MailOpen, count: counts.unread > 0 ? counts.unread : undefined },
    { id: 'starred', label: 'Starred', icon: Star, count: counts.starred > 0 ? counts.starred : undefined },
    { id: 'flagged', label: 'Flagged', icon: Flag, count: counts.flagged > 0 ? counts.flagged : undefined },
    { id: 'attachments', label: 'Attachments', icon: Paperclip, count: counts.attachments > 0 ? counts.attachments : undefined },
    { id: 'linked', label: 'Linked Matters', icon: Link2, count: counts.linked > 0 ? counts.linked : undefined },
    { id: 'snoozed', label: 'Snoozed', icon: Clock, count: counts.snoozed > 0 ? counts.snoozed : undefined },
  ];

  const folderItems: Array<{
    id: MailFolder;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }> = [
    { id: 'inbox', label: 'Inbox', icon: Inbox, count: counts.inboxUnread > 0 ? counts.inboxUnread : undefined },
    { id: 'scheduled', label: 'Scheduled', icon: CalendarClock, count: counts.scheduled > 0 ? counts.scheduled : undefined },
    { id: 'sent', label: 'Sent', icon: Send },
    { id: 'drafts', label: 'Drafts', icon: FileEdit, count: counts.drafts > 0 ? counts.drafts : undefined },
    { id: 'archive', label: 'Archive', icon: Archive },
    { id: 'trash', label: 'Trash', icon: Trash2, count: counts.trash > 0 ? counts.trash : undefined },
  ];

  const allOnPageSelected = messages.length > 0 && checkedIds.size === messages.length;

  const renderFoldersDrawerContent = () => (
    <>
      <div className="p-3 border-b border-slate-200/80 dark:border-slate-800/80">
        <button
          type="button"
          onClick={() => openCompose('new')}
          className="w-full min-h-[44px] md:min-h-[38px] inline-flex items-center justify-center gap-2 px-4 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold shadow-xs transition-colors whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Compose</span>
        </button>
      </div>

      {/* Account switcher inside drawer when multiple accounts exist */}
      {accounts.length > 1 && (
        <div className="px-3 pt-3 pb-1">
          <label className="block text-[11px] font-semibold text-slate-400 dark:text-slate-500 mb-1">
            Active Mailbox
          </label>
          <select
            value={activeAccount?.id || ''}
            onChange={(e) => {
              setActiveAccountId(e.target.value);
              setSelectedId(null);
              setCheckedIds(new Set());
              setPage(1);
            }}
            className="w-full min-h-[44px] md:min-h-[36px] px-2.5 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
            aria-label="Switch active mailbox"
          >
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.email_address}
                {acc.is_default_account ? ' (Default)' : ''}
              </option>
            ))}
          </select>
        </div>
      )}

      <nav aria-label="Mail folders and smart views" className="flex-1 overflow-y-auto px-2 py-3 space-y-4">
        {/* Mailboxes Section */}
        <div className="space-y-0.5">
          <p className="px-3 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
            Mailboxes
          </p>
          {folderItems.map((item) => {
            const Icon = item.icon;
            const isActive = folder === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectFolder(item.id)}
                className={`w-full min-h-[44px] md:min-h-[36px] flex items-center justify-between px-3 py-2 md:py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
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
        </div>

        {/* Smart Views Section */}
        <div className="space-y-0.5 pt-2 border-t border-slate-200/80 dark:border-slate-800/80">
          <p className="px-3 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
            Smart Views
          </p>
          {smartViewItems.map((item) => {
            const Icon = item.icon;
            const isActive = folder === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectFolder(item.id)}
                className={`w-full min-h-[44px] md:min-h-[36px] flex items-center justify-between px-3 py-2 md:py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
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
        </div>

        {/* Settings & History Section inside Drawer */}
        <div className="space-y-0.5 pt-2 border-t border-slate-200/80 dark:border-slate-800/80">
          <p className="px-3 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
            Mail Settings &amp; Sync
          </p>
          <button
            type="button"
            onClick={() => openSettings('signature')}
            className="w-full min-h-[44px] md:min-h-[36px] flex items-center gap-2.5 px-3 py-2 md:py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
          >
            <PenLine className="w-4 h-4 text-[#0070F2] shrink-0" />
            <span className="truncate">E-Signature &amp; Logo</span>
          </button>
          <button
            type="button"
            onClick={() => openSettings('accounts')}
            className="w-full min-h-[44px] md:min-h-[36px] flex items-center gap-2.5 px-3 py-2 md:py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
          >
            <Settings className="w-4 h-4 shrink-0" />
            <span className="truncate">cPanel Mailbox Settings</span>
          </button>
          {activeAccount && (
            <button
              type="button"
              onClick={handleLoadOlderHistory}
              disabled={backfilling}
              className="w-full min-h-[44px] md:min-h-[36px] flex items-center gap-2.5 px-3 py-2 md:py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {backfilling ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#0070F2] shrink-0" />
              ) : (
                <History className="w-4 h-4 shrink-0" />
              )}
              <span className="truncate">
                {backfilling ? 'Loading Older History...' : 'Load Older History'}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setFoldersDrawerOpen(false);
              setShowShortcuts(true);
            }}
            className="hidden md:flex w-full min-h-[36px] items-center gap-2.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
          >
            <Keyboard className="w-4 h-4 shrink-0" />
            <span className="truncate">Keyboard Shortcuts</span>
          </button>
        </div>
      </nav>

      {/* Drawer Footer Metadata */}
      <div className="px-3.5 py-2.5 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5 tabular-nums">
        {activeAccount ? (
          <>
            <p className="truncate font-medium text-slate-700 dark:text-slate-300">
              {activeAccount.email_address}
            </p>
            <p className="truncate">
              Synced since {formatWindowDate(activeAccount.oldest_synced_date)}
              {activeAccount.last_synced_at
                ? ` · Updated ${formatShortMailDate(activeAccount.last_synced_at)}`
                : ''}
            </p>
          </>
        ) : (
          <button
            type="button"
            onClick={() => openSettings('accounts')}
            className="text-[#0070F2] dark:text-blue-400 hover:underline font-medium cursor-pointer"
          >
            Connect cPanel Mailbox
          </button>
        )}
      </div>
    </>
  );

  return (
    <div className="flex flex-col w-full max-w-full h-[calc(100dvh-8.5rem)] md:h-[calc(100vh-7.5rem)] min-h-[520px] md:min-h-[620px] bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
      {/* Compact Mobile Top Header (<768px; hidden when Reading Pane is open) */}
      <div
        className={`md:hidden px-2.5 py-1.5 bg-slate-50/95 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 items-center justify-between gap-1.5 shrink-0 ${
          selectedId ? 'hidden' : 'flex'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => setFoldersDrawerOpen(true)}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            aria-label="Open folders and mail settings"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h1 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {FOLDER_LABELS[folder]}
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {activeAccount
                ? activeAccount.email_address
                : loadingAccounts
                  ? 'Loading mailbox...'
                  : 'Connect cPanel mailbox'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={handleSyncNow}
            disabled={syncing || !activeAccount}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            aria-label="Sync mailbox now"
            title="Sync Now"
          >
            <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin text-[#0070F2]' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => openCompose('new')}
            className="min-h-[44px] px-3 inline-flex items-center justify-center gap-1 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
            aria-label="Compose new email"
          >
            <Plus className="w-4 h-4" />
            <span>New</span>
          </button>
        </div>
      </div>

      {/* Desktop Top Bar with Collapsible Drawer Toggle + Compact Folder Switcher (md+) */}
      <div className="hidden md:flex px-3.5 py-2 bg-slate-50/90 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setFoldersDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            aria-label="Open folders, smart views, and mail settings"
            title="Folders, Smart Views & Settings"
          >
            <Menu className="w-4 h-4 text-[#0070F2]" />
            <span>Folders</span>
          </button>

          {/* Compact Folder / Smart View Switcher */}
          <select
            value={folder}
            onChange={(e) => handleSelectFolder(e.target.value as MailFolder)}
            className="text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2] cursor-pointer"
            aria-label="Switch mailbox folder or smart view"
          >
            <optgroup label="Mailboxes">
              {folderItems.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                  {item.count !== undefined ? ` (${item.count})` : ''}
                </option>
              ))}
            </optgroup>
            <optgroup label="Smart Views">
              {smartViewItems.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                  {item.count !== undefined ? ` (${item.count})` : ''}
                </option>
              ))}
            </optgroup>
          </select>

          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">/</span>

          {accounts.length > 1 ? (
            <select
              value={activeAccount?.id || ''}
              onChange={(e) => {
                setActiveAccountId(e.target.value);
                setSelectedId(null);
                setCheckedIds(new Set());
                setPage(1);
              }}
              className="max-w-[220px] text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#0070F2] truncate"
              aria-label="Active mailbox"
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.email_address}
                  {acc.is_default_account ? ' (Default)' : ''}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-xs text-slate-600 dark:text-slate-400 truncate">
              {activeAccount
                ? activeAccount.email_address
                : loadingAccounts
                  ? 'Loading mailbox...'
                  : 'No cPanel mailbox connected'}
            </span>
          )}

          {activeAccount?.last_synced_at && (
            <span className="hidden xl:inline text-xs text-slate-400 dark:text-slate-500 tabular-nums whitespace-nowrap">
              · Synced {formatShortMailDate(activeAccount.last_synced_at)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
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
            onClick={() => openCompose('new')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Compose</span>
          </button>
        </div>
      </div>

      {/* PocketBase Persistence / Provisioning / Schema Drift Banner */}
      {storageStatus && (storageStatus.backend !== 'pocketbase' || storageStatus.hasSchemaDrift) && (
        <div className="px-3.5 md:px-4 py-2 bg-amber-50 dark:bg-amber-950/35 border-b border-amber-200 dark:border-amber-900/70 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Database className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
            <span className="truncate sm:whitespace-normal">
              {storageStatus.missingCollections.length > 0
                ? `PocketBase setup required: missing ${storageStatus.missingCollections.join(' & ')} collection${storageStatus.missingCollections.length > 1 ? 's' : ''}.`
                : storageStatus.message || 'PocketBase mail storage requires attention.'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleBootstrapStorage()}
              disabled={bootstrappingStorage}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-700 hover:bg-amber-800 disabled:opacity-60 text-white text-[11px] font-semibold cursor-pointer"
            >
              {bootstrappingStorage && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>{bootstrappingStorage ? 'Provisioning...' : 'Provision Collections'}</span>
            </button>
            <button
              type="button"
              onClick={() => openSettings('accounts')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-amber-300 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-amber-900 dark:text-amber-200 text-[11px] font-medium cursor-pointer"
            >
              <span>Schema JSON</span>
            </button>
            <a
              href={storageStatus.pocketbaseAdminUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-amber-300 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-amber-900 dark:text-amber-200 text-[11px] font-medium"
            >
              <span>PocketBase Admin</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      )}

      {storageStatus?.backend === 'pocketbase' && activeAccount?.needs_password_reentry && (
        <div className="px-3.5 md:px-4 py-2 bg-amber-50 dark:bg-amber-950/35 border-b border-amber-200 dark:border-amber-900/70 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <KeyRound className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
            <span className="truncate sm:whitespace-normal">
              Saved mailbox &amp; synced emails loaded from PocketBase, but the encryption key changed. Re-enter the cPanel password to resume sync and sending.
            </span>
          </div>
          <button
            type="button"
            onClick={() => openSettings('accounts')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-700 hover:bg-amber-800 text-white text-[11px] font-semibold cursor-pointer shrink-0"
          >
            <span>Update Password</span>
          </button>
        </div>
      )}

      {/* Inline Feedback Notice */}
      {statusNotice && (
        <div
          className={`px-3.5 md:px-4 py-2 border-b text-xs flex items-center justify-between gap-2 shrink-0 ${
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
            className="p-1 hover:opacity-75 cursor-pointer shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Collapsible Folders, Smart Views & Mail Settings Drawer (Desktop + Mobile) */}
      {foldersDrawerOpen && (
        <div
          className="fixed inset-0 z-40 flex"
          role="dialog"
          aria-modal="true"
          aria-label="Mail folders, smart views, and settings"
        >
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px]"
            onClick={() => setFoldersDrawerOpen(false)}
          />
          <aside className="relative z-10 w-[82vw] max-w-[300px] sm:w-[290px] h-full bg-slate-50 dark:bg-slate-950 border-r border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Mail className="w-4 h-4 text-[#0070F2] shrink-0" />
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  Firm Mail
                </span>
              </div>
              <button
                type="button"
                onClick={() => setFoldersDrawerOpen(false)}
                className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Close folders drawer"
              >
                <X className="w-5 h-5 md:w-4 md:h-4" />
              </button>
            </div>
            {renderFoldersDrawerContent()}
          </aside>
        </div>
      )}

      {/* 2-Pane Desktop / 1-Pane Mobile Workspace Body (Left: Thread List, Right: Reading Pane) */}
      <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden">
        {/* Pane 1: Searchable Thread List & Bulk Triage Bar */}
        <section
          className={`w-full md:w-[340px] lg:w-[390px] xl:w-[420px] min-w-0 border-r-0 md:border-r border-slate-200 dark:border-slate-800 flex-col shrink-0 bg-white dark:bg-slate-900 ${
            selectedId ? 'hidden md:flex' : 'flex'
          }`}
        >
          {/* Search + Quick Operator Filters */}
          <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 space-y-2">
            <div className="relative">
              <Search className="w-4 h-4 md:w-3.5 md:h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={`Search ${FOLDER_LABELS[folder]}...`}
                className="w-full min-h-[42px] md:min-h-0 pl-9 md:pl-8 pr-9 md:pr-7 py-2 md:py-1.5 text-sm md:text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                aria-label="Search emails"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 md:p-1 inline-flex items-center justify-center text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4 md:w-3.5 md:h-3.5" />
                </button>
              )}
            </div>

            {/* Quick Search Operator Buttons */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {[
                { label: 'Unread', token: 'is:unread' },
                { label: 'Flagged', token: 'is:flagged' },
                { label: 'Has File', token: 'has:attachment' },
                { label: 'Linked', token: 'is:linked' },
              ].map((op) => {
                const active = searchInput.toLowerCase().includes(op.token);
                return (
                  <button
                    key={op.token}
                    type="button"
                    onClick={() => toggleSearchOperator(op.token)}
                    className={`min-h-[34px] md:min-h-0 px-2.5 md:px-2 py-1 rounded-md text-xs md:text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#0070F2] text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {op.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Bulk Selection & Triage Strip */}
          {activeAccount && messages.length > 0 && (
            <div className="px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/80 flex flex-wrap items-center justify-between gap-2 relative shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  className="min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center text-slate-500 hover:text-[#0070F2] cursor-pointer shrink-0"
                  aria-label={allOnPageSelected ? 'Deselect all messages' : 'Select all messages on page'}
                >
                  {allOnPageSelected ? (
                    <CheckSquare className="w-4 h-4 text-[#0070F2]" />
                  ) : (
                    <Square className="w-4 h-4" />
                  )}
                </button>
                <span className="text-xs md:text-[11px] font-medium text-slate-600 dark:text-slate-300 tabular-nums truncate">
                  {checkedIds.size > 0
                    ? `${checkedIds.size} selected`
                    : `${FOLDER_LABELS[folder]} · ${totalItems}`}
                </span>
              </div>

              {checkedIds.size > 0 && (
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkAction('mark_read')}
                    className="min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    title="Mark selected as read"
                    aria-label="Mark selected as read"
                  >
                    <MailOpen className="w-4 h-4 md:w-3.5 md:h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkAction('mark_unread')}
                    className="min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    title="Mark selected as unread"
                    aria-label="Mark selected as unread"
                  >
                    <Mail className="w-4 h-4 md:w-3.5 md:h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkAction('flag')}
                    className="min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    title="Flag selected"
                    aria-label="Flag selected"
                  >
                    <Flag className="w-4 h-4 md:w-3.5 md:h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkAction('archive')}
                    className="min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    title="Archive selected"
                    aria-label="Archive selected"
                  >
                    <Archive className="w-4 h-4 md:w-3.5 md:h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => {
                      setShowBulkSnooze((v) => !v);
                      setShowBulkMove(false);
                    }}
                    className={`min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer ${
                      showBulkSnooze
                        ? 'text-[#0070F2] bg-blue-50 dark:bg-blue-950/40'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                    title="Snooze / Follow-up"
                    aria-label="Snooze selected"
                  >
                    <Clock className="w-4 h-4 md:w-3.5 md:h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => {
                      setShowBulkMove((v) => !v);
                      setShowBulkSnooze(false);
                    }}
                    className={`min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer ${
                      showBulkMove
                        ? 'text-[#0070F2] bg-blue-50 dark:bg-blue-950/40'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                    title="Move to folder"
                    aria-label="Move selected to folder"
                  >
                    <FolderInput className="w-4 h-4 md:w-3.5 md:h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkAction('delete')}
                    className="min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-600 hover:text-rose-600 dark:text-slate-300 cursor-pointer"
                    title="Delete selected"
                    aria-label="Delete selected"
                  >
                    <Trash2 className="w-4 h-4 md:w-3.5 md:h-3.5" />
                  </button>
                </div>
              )}

              {/* Bulk Snooze Popover */}
              {showBulkSnooze && checkedIds.size > 0 && (
                <div className="absolute right-2 top-full mt-1 z-20 w-64 max-w-[calc(100vw-2rem)] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl p-2 space-y-1">
                  <p className="px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    Snooze {checkedIds.size} conversation{checkedIds.size === 1 ? '' : 's'}
                  </p>
                  {snoozePresets.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => void handleBulkAction('snooze', { snoozed_until: p.iso })}
                      className="w-full min-h-[40px] md:min-h-0 flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-slate-100 dark:hover:bg-slate-800 text-xs cursor-pointer"
                    >
                      <span className="font-medium text-slate-800 dark:text-slate-200">{p.label}</span>
                      <span className="text-[11px] tabular-nums text-slate-400">{p.subtitle}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => void handleBulkAction('unsnooze')}
                    className="w-full min-h-[40px] md:min-h-0 text-left px-2 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-[#0070F2] dark:text-blue-400 border-t border-slate-100 dark:border-slate-800 mt-1 pt-2 cursor-pointer"
                  >
                    Clear Snooze (Return to Inbox)
                  </button>
                </div>
              )}

              {/* Bulk Move Folder Popover */}
              {showBulkMove && checkedIds.size > 0 && (
                <div className="absolute right-2 top-full mt-1 z-20 w-44 max-w-[calc(100vw-2rem)] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl p-1.5 space-y-0.5">
                  <p className="px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    Move to folder
                  </p>
                  {(['inbox', 'archive', 'trash'] as const).map((target) => (
                    <button
                      key={target}
                      type="button"
                      onClick={() => void handleBulkAction('move', { folder: target })}
                      className="w-full min-h-[40px] md:min-h-0 text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer"
                    >
                      {FOLDER_LABELS[target]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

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
                    Add your cPanel IMAP and SMTP details to sync the last 90 days of correspondence, configure e-signatures, and link threads to cases or mortgages.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openSettings('accounts')}
                  className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition-colors cursor-pointer"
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
                  {searchQuery
                    ? `No emails matching "${searchQuery}"`
                    : `No emails in ${FOLDER_LABELS[folder]}`}
                </p>
                {folder === 'inbox' && !searchQuery && (
                  <button
                    type="button"
                    onClick={handleSyncNow}
                    disabled={syncing}
                    className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3.5 py-2 md:py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                    <span>Sync Now (90-Day Window)</span>
                  </button>
                )}
              </div>
            ) : (
              messages.map((msg) => {
                const isSelected = selectedId === msg.id;
                const isChecked = checkedIds.has(msg.id);
                const displaySender =
                  msg.folder === 'sent' || msg.folder === 'drafts' || msg.folder === 'scheduled'
                    ? `To: ${msg.to_addresses || '(No recipient)'}`
                    : msg.from_name || msg.from_email || 'Unknown';
                const threadCount = Number(msg.thread_count || 1);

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
                    className={`group px-3 py-3 md:py-2.5 cursor-pointer transition-colors select-none ${
                      isSelected
                        ? 'bg-blue-50/90 dark:bg-blue-950/35'
                        : isChecked
                          ? 'bg-blue-50/50 dark:bg-blue-950/20'
                          : !msg.is_read
                            ? 'bg-slate-50/80 dark:bg-slate-800/35 hover:bg-slate-100/80 dark:hover:bg-slate-800/60'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <button
                          type="button"
                          onClick={(e) => toggleRowCheck(msg.id, e)}
                          className={`p-1 md:p-0.5 shrink-0 cursor-pointer transition-opacity ${
                            isChecked
                              ? 'text-[#0070F2] opacity-100'
                              : 'text-slate-300 dark:text-slate-600 hover:text-slate-600 dark:hover:text-slate-300'
                          }`}
                          aria-label={isChecked ? 'Unselect message' : 'Select message'}
                        >
                          {isChecked ? (
                            <CheckSquare className="w-4 h-4 md:w-3.5 md:h-3.5" />
                          ) : (
                            <Square className="w-4 h-4 md:w-3.5 md:h-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={(e) => void handleToggleStar(msg, e)}
                          className={`p-1 md:p-0.5 shrink-0 cursor-pointer ${
                            msg.is_starred
                              ? 'text-amber-500'
                              : 'text-slate-300 dark:text-slate-600 hover:text-amber-400'
                          }`}
                          aria-label={msg.is_starred ? 'Unstar message' : 'Star message'}
                        >
                          <Star className={`w-4 h-4 md:w-3.5 md:h-3.5 ${msg.is_starred ? 'fill-amber-400' : ''}`} />
                        </button>

                        <button
                          type="button"
                          onClick={(e) => void handleToggleFlag(msg, e)}
                          className={`p-1 md:p-0.5 shrink-0 cursor-pointer ${
                            msg.is_flagged
                              ? 'text-rose-500'
                              : 'text-slate-300 dark:text-slate-600 hover:text-rose-400'
                          }`}
                          aria-label={msg.is_flagged ? 'Remove follow-up flag' : 'Flag for follow-up'}
                        >
                          <Flag className={`w-3.5 h-3.5 md:w-3 md:h-3 ${msg.is_flagged ? 'fill-rose-500' : ''}`} />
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

                        {threadCount > 1 && (
                          <span
                            className="inline-flex items-center gap-0.5 text-[11px] font-semibold tabular-nums text-slate-500 dark:text-slate-400 shrink-0"
                            title={`${threadCount} messages in thread`}
                          >
                            <MessagesSquare className="w-3 h-3" />
                            <span>{threadCount}</span>
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {msg.has_attachments && (
                          <Paperclip className="w-3 h-3 text-slate-400" aria-label="Has attachments" />
                        )}
                        <span className="text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                          {formatShortMailDate(msg.scheduled_send_at || msg.date_sent)}
                        </span>
                      </div>
                    </div>

                    <p
                      className={`text-xs truncate mt-0.5 pl-11 md:pl-10 ${
                        !msg.is_read
                          ? 'font-semibold text-slate-900 dark:text-slate-100'
                          : 'text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {msg.subject || '(No Subject)'}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5 pl-11 md:pl-10">
                      {msg.snippet || 'No preview available'}
                    </p>

                    {/* Clean Unboxed Metadata Line (Matter Link / Snooze / Scheduled) */}
                    {(msg.linked_case_label ||
                      msg.linked_mortgage_label ||
                      msg.snoozed_until ||
                      msg.scheduled_send_at) && (
                      <div className="mt-1 pl-11 md:pl-10 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] min-w-0">
                        {msg.scheduled_send_at && msg.folder === 'scheduled' && (
                          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium tabular-nums">
                            <CalendarClock className="w-3 h-3 shrink-0" />
                            <span>Scheduled {formatShortMailDate(msg.scheduled_send_at)}</span>
                          </span>
                        )}
                        {msg.snoozed_until && (
                          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium tabular-nums">
                            <Clock className="w-3 h-3 shrink-0" />
                            <span>Follow-up {formatShortMailDate(msg.snoozed_until)}</span>
                          </span>
                        )}
                        {msg.linked_case_label && (
                          <span className="inline-flex items-center gap-1 text-[#0057D2] dark:text-blue-400 max-w-full truncate">
                            <Briefcase className="w-3 h-3 shrink-0" />
                            <span className="truncate">{msg.linked_case_label}</span>
                          </span>
                        )}
                        {msg.linked_mortgage_label && (
                          <span className="inline-flex items-center gap-1 text-[#0057D2] dark:text-blue-400 max-w-full truncate">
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

          {/* List Pagination Footer */}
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
                      className="min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 md:p-1 inline-flex items-center justify-center rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      aria-label="Previous page"
                    >
                      <ChevronLeft className="w-4 h-4 md:w-3.5 md:h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      className="min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 md:p-1 inline-flex items-center justify-center rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      aria-label="Next page"
                    >
                      <ChevronRight className="w-4 h-4 md:w-3.5 md:h-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Pane 3: Reading Pane */}
        <main
          className={`flex-1 min-w-0 flex-col bg-white dark:bg-slate-900 overflow-hidden ${
            selectedId ? 'flex' : 'hidden md:flex'
          }`}
        >
          {!selectedId ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-slate-500 dark:text-slate-400 space-y-2.5">
              <MailOpen className="w-9 h-9 text-slate-300 dark:text-slate-700" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                Select a conversation to read
              </p>
              <p className="text-xs max-w-sm leading-relaxed">
                Use <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">j</span> /{' '}
                <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">k</span> to navigate,{' '}
                <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">/</span> to search, or{' '}
                <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">c</span> to compose a new message.
              </p>
            </div>
          ) : loadingDetail ? (
            <div className="flex-1 flex flex-col">
              {/* Sticky mobile back bar even while loading */}
              <div className="md:hidden sticky top-0 z-20 px-2.5 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="min-h-[44px] px-2.5 inline-flex items-center gap-1 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>{FOLDER_LABELS[folder]}</span>
                </button>
              </div>
              <div className="flex-1 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-[#0070F2]" />
                <span>Loading conversation...</span>
              </div>
            </div>
          ) : !selectedMessage ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 text-xs text-slate-500 p-4">
              <span>Message unavailable.</span>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="md:hidden min-h-[44px] px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Back to {FOLDER_LABELS[folder]}
              </button>
            </div>
          ) : (
            <>
              {/* Sticky Reading Pane Action Toolbar (Compact & Back-Enabled on Mobile) */}
              <div className="sticky top-0 z-20 px-2.5 sm:px-4 py-1.5 sm:py-2.5 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 shrink-0 relative">
                <div className="flex items-center gap-1 sm:gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    className="md:hidden min-h-[44px] px-2.5 inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                    aria-label={`Back to ${FOLDER_LABELS[folder]}`}
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>{FOLDER_LABELS[folder]}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => openCompose('reply', selectedMessage)}
                    className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Reply className="w-3.5 h-3.5" />
                    <span>Reply</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openCompose('reply_all', selectedMessage)}
                    className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ReplyAll className="w-3.5 h-3.5" />
                    <span>Reply All</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openCompose('forward', selectedMessage)}
                    className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Forward className="w-3.5 h-3.5" />
                    <span className="hidden xs:inline sm:inline">Forward</span>
                  </button>
                </div>

                <div className="flex items-center gap-0.5 sm:gap-1 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      setLinkModalOpen((v) => !v);
                      setShowDetailSnooze(false);
                      setShowDetailMove(false);
                    }}
                    className={`min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      linkModalOpen || selectedMessage.linked_case_id || selectedMessage.linked_mortgage_id
                        ? 'border-[#0070F2] text-[#0070F2] dark:text-blue-400 bg-blue-50/70 dark:bg-blue-950/30'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                    aria-label="Link to Case or Mortgage"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    <span className="hidden lg:inline">Link Matter</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleToggleFlag(selectedMessage)}
                    className="min-h-[44px] min-w-[40px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    title={selectedMessage.is_flagged ? 'Remove follow-up flag (f)' : 'Flag for follow-up (f)'}
                    aria-label={selectedMessage.is_flagged ? 'Remove follow-up flag' : 'Flag for follow-up'}
                  >
                    <Flag
                      className={`w-4 h-4 ${selectedMessage.is_flagged ? 'text-rose-500 fill-rose-500' : ''}`}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleToggleStar(selectedMessage)}
                    className="min-h-[44px] min-w-[40px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    title={selectedMessage.is_starred ? 'Unstar (s)' : 'Star (s)'}
                    aria-label={selectedMessage.is_starred ? 'Unstar' : 'Star'}
                  >
                    <Star
                      className={`w-4 h-4 ${selectedMessage.is_starred ? 'text-amber-500 fill-amber-400' : ''}`}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowDetailSnooze((v) => !v);
                      setShowDetailMove(false);
                      setLinkModalOpen(false);
                    }}
                    className={`min-h-[44px] min-w-[40px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer ${
                      showDetailSnooze || selectedMessage.snoozed_until
                        ? 'text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                    title="Snooze / Follow-up"
                    aria-label="Snooze conversation"
                  >
                    <Clock className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowDetailMove((v) => !v);
                      setShowDetailSnooze(false);
                      setLinkModalOpen(false);
                    }}
                    className="min-h-[44px] min-w-[40px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    title="Move to folder"
                    aria-label="Move to folder"
                  >
                    <FolderInput className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleToggleRead(selectedMessage)}
                    className="hidden sm:inline-flex p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    title={selectedMessage.is_read ? 'Mark as unread' : 'Mark as read'}
                    aria-label={selectedMessage.is_read ? 'Mark as unread' : 'Mark as read'}
                  >
                    <MailOpen className="w-4 h-4" />
                  </button>

                  {selectedMessage.folder === 'trash' ? (
                    <button
                      type="button"
                      onClick={() => void handleRestoreFromTrash(selectedMessage)}
                      className="min-h-[44px] min-w-[40px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                      title="Restore to Inbox"
                      aria-label="Restore to Inbox"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleArchiveToggle(selectedMessage)}
                      className="min-h-[44px] min-w-[40px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                      title={selectedMessage.is_archived ? 'Move to Inbox' : 'Archive (e)'}
                      aria-label={selectedMessage.is_archived ? 'Move to Inbox' : 'Archive'}
                    >
                      <Archive className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      void handleTrashOrDelete(selectedMessage, selectedMessage.folder === 'trash')
                    }
                    className="min-h-[44px] min-w-[40px] md:min-h-0 md:min-w-0 md:p-1.5 inline-flex items-center justify-center rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-600 hover:text-rose-600 dark:text-slate-300 cursor-pointer"
                    title={selectedMessage.folder === 'trash' ? 'Delete permanently' : 'Move to Trash'}
                    aria-label={selectedMessage.folder === 'trash' ? 'Delete permanently' : 'Move to Trash'}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                {/* Single-message Snooze Popover */}
                {showDetailSnooze && (
                  <div className="absolute right-3 top-full mt-1 z-30 w-64 max-w-[calc(100vw-2rem)] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl p-2.5 space-y-1">
                    <p className="px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      Snooze &amp; Follow-up Reminder
                    </p>
                    {snoozePresets.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => void handleSnoozeSingle(selectedMessage, p.iso)}
                        className="w-full min-h-[40px] md:min-h-0 flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-slate-100 dark:hover:bg-slate-800 text-xs cursor-pointer"
                      >
                        <span className="font-medium text-slate-800 dark:text-slate-200">{p.label}</span>
                        <span className="text-[11px] tabular-nums text-slate-400">{p.subtitle}</span>
                      </button>
                    ))}
                    {selectedMessage.snoozed_until && (
                      <button
                        type="button"
                        onClick={() => void handleSnoozeSingle(selectedMessage, '')}
                        className="w-full min-h-[40px] md:min-h-0 text-left px-2 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-[#0070F2] dark:text-blue-400 border-t border-slate-100 dark:border-slate-800 mt-1 pt-2 cursor-pointer"
                      >
                        Clear Snooze
                      </button>
                    )}
                  </div>
                )}

                {/* Single-message Move Folder Popover */}
                {showDetailMove && (
                  <div className="absolute right-3 top-full mt-1 z-30 w-44 max-w-[calc(100vw-2rem)] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl p-1.5 space-y-0.5">
                    <p className="px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      Move to folder
                    </p>
                    {(['inbox', 'archive', 'trash'] as const).map((target) => (
                      <button
                        key={target}
                        type="button"
                        onClick={() => void handleMoveSingle(selectedMessage, target)}
                        className="w-full min-h-[40px] md:min-h-0 text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer"
                      >
                        {FOLDER_LABELS[target]}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Scheduled Send Action Banner */}
              {(selectedMessage.folder === 'scheduled' || selectedMessage.schedule_status === 'scheduled') && (
                <div className="px-4 sm:px-5 py-2.5 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
                  <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
                    <CalendarClock className="w-4 h-4 shrink-0" />
                    <span>
                      Queued to send on{' '}
                      <strong className="tabular-nums">
                        {formatFullMailDate(selectedMessage.scheduled_send_at)}
                      </strong>
                    </span>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      disabled={scheduledActionBusy}
                      onClick={() => void handleSendScheduledNow(selectedMessage)}
                      className="min-h-[38px] md:min-h-0 px-3 py-1.5 md:py-1 rounded-md bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-50 text-white font-medium cursor-pointer"
                    >
                      Send Now
                    </button>
                    <button
                      type="button"
                      disabled={scheduledActionBusy}
                      onClick={() => void handleCancelScheduled(selectedMessage)}
                      className="min-h-[38px] md:min-h-0 px-3 py-1.5 md:py-1 rounded-md border border-amber-300 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-amber-900 dark:text-amber-200 font-medium cursor-pointer"
                    >
                      Cancel &amp; Edit Draft
                    </button>
                  </div>
                </div>
              )}

              {/* Snoozed Reminder Banner */}
              {selectedMessage.snoozed_until && (
                <div className="px-4 sm:px-5 py-2 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
                  <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>
                      Follow-up reminder set for{' '}
                      <strong className="tabular-nums">
                        {formatFullMailDate(selectedMessage.snoozed_until)}
                      </strong>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSnoozeSingle(selectedMessage, '')}
                    className="text-[#0070F2] dark:text-blue-400 hover:underline font-medium cursor-pointer"
                  >
                    Unsnooze to Inbox
                  </button>
                </div>
              )}

              {/* Link Matter Popover inside Reading Pane */}
              {linkModalOpen && (
                <div className="px-4 sm:px-5 py-3 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 space-y-2.5 shrink-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      Link Conversation to Case or Mortgage File
                    </span>
                    <button
                      type="button"
                      onClick={() => setLinkModalOpen(false)}
                      className="min-h-[36px] md:min-h-0 px-2 text-xs font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                  <input
                    type="text"
                    value={linkSearch}
                    onChange={(e) => setLinkSearch(e.target.value)}
                    placeholder="Search case number, client, borrower, PRN, or Centenary RIM..."
                    className="w-full min-h-[42px] md:min-h-0 px-3 py-1.5 text-sm md:text-xs rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                  />
                  {loadingLinkTargets ? (
                    <div className="flex items-center gap-2 text-xs text-slate-500 py-1">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Searching firm matters...</span>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 max-h-52 overflow-y-auto">
                      <div>
                        <p className="text-[11px] font-semibold text-slate-500 mb-1">
                          Litigation Cases ({linkTargets.cases.length})
                        </p>
                        <div className="space-y-1">
                          {linkTargets.cases.slice(0, 8).map((c) => (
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
                              className={`w-full min-h-[44px] md:min-h-0 text-left px-2.5 py-2 md:py-1.5 rounded text-xs transition-colors cursor-pointer ${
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
                                    : 'text-slate-500'
                                }`}
                              >
                                {c.subtitle}
                              </div>
                            </button>
                          ))}
                          {linkTargets.cases.length === 0 && (
                            <p className="text-xs text-slate-400">No matching cases.</p>
                          )}
                        </div>
                      </div>

                      <div>
                        <p className="text-[11px] font-semibold text-slate-500 mb-1">
                          Mortgages — FTB / OPB / Centenary ({linkTargets.mortgages.length})
                        </p>
                        <div className="space-y-1">
                          {linkTargets.mortgages.slice(0, 8).map((m) => (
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
                              className={`w-full min-h-[44px] md:min-h-0 text-left px-2.5 py-2 md:py-1.5 rounded text-xs transition-colors cursor-pointer ${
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
                                    : 'text-slate-500'
                                }`}
                              >
                                {m.subtitle}
                              </div>
                            </button>
                          ))}
                          {linkTargets.mortgages.length === 0 && (
                            <p className="text-xs text-slate-400">No matching mortgages.</p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Scrollable Email Content + Thread */}
              <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5 space-y-4 sm:space-y-5 min-w-0">
                {/* Subject & Linked Matter Summary */}
                <div className="space-y-2 min-w-0">
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="text-base sm:text-lg font-semibold text-slate-950 dark:text-white leading-snug break-words min-w-0">
                      {selectedMessage.subject || '(No Subject)'}
                    </h2>
                    {threadMessages.length > 0 && (
                      <span className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap shrink-0 mt-0.5">
                        {threadMessages.length + 1} messages
                      </span>
                    )}
                  </div>

                  {(selectedMessage.linked_case_label || selectedMessage.linked_mortgage_label) && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                      {selectedMessage.linked_case_label && (
                        <span className="inline-flex items-center gap-1.5 max-w-full">
                          <Briefcase className="w-3.5 h-3.5 text-[#0070F2] shrink-0" />
                          <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                            Case: {selectedMessage.linked_case_label}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void handleSaveLink({ linked_case_id: '', linked_case_label: '' })
                            }
                            className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                            title="Unlink case"
                            aria-label="Unlink case"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      )}
                      {selectedMessage.linked_mortgage_label && (
                        <span className="inline-flex items-center gap-1.5 max-w-full">
                          <Landmark className="w-3.5 h-3.5 text-[#0070F2] shrink-0" />
                          <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                            Mortgage: {selectedMessage.linked_mortgage_label}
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
                            className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                            title="Unlink mortgage"
                            aria-label="Unlink mortgage"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Message Sender Metadata Header */}
                <div className="pb-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-start justify-between gap-2 sm:gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-baseline gap-1.5">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 break-words">
                        {selectedMessage.from_name || selectedMessage.from_email}
                      </span>
                      {selectedMessage.from_email && (
                        <span className="text-xs text-slate-500 dark:text-slate-400 break-all">
                          &lt;{selectedMessage.from_email}&gt;
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
                      To: {selectedMessage.to_addresses || '—'}
                      {selectedMessage.cc_addresses ? ` · Cc: ${selectedMessage.cc_addresses}` : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {formatFullMailDate(selectedMessage.date_sent)}
                    </span>
                    {selectedMessage.html_body && (
                      <button
                        type="button"
                        onClick={() => setViewPlainText((v) => !v)}
                        className="text-xs md:text-[11px] font-medium text-slate-500 hover:text-[#0070F2] dark:hover:text-blue-400 underline cursor-pointer"
                      >
                        {viewPlainText ? 'Rich HTML' : 'Plain Text'}
                      </button>
                    )}
                  </div>
                </div>

                {/* Attachments Strip */}
                {selectedMessage.attachments_json && selectedMessage.attachments_json.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Attachments ({selectedMessage.attachments_json.length})
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {selectedMessage.attachments_json.map((att) => (
                        <button
                          key={`${selectedMessage.id}-att-${att.index}`}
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
                          className="min-h-[44px] md:min-h-0 max-w-full inline-flex items-center gap-2 px-3 py-2 md:py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs text-slate-800 dark:text-slate-200 transition-colors cursor-pointer"
                        >
                          <Paperclip className="w-3.5 h-3.5 text-[#0070F2] shrink-0" />
                          <span className="max-w-[180px] sm:max-w-[220px] truncate font-medium">
                            {att.filename}
                          </span>
                          <span className="text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                            {formatBytesCompact(att.size)}
                          </span>
                          <Download className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Safe Email Body Renderer (Sandboxed iframe for HTML) */}
                <div className="min-w-0">
                  {selectedMessage.html_body && !viewPlainText ? (
                    <iframe
                      title={selectedMessage.subject || 'Email body'}
                      sandbox="allow-popups allow-popups-to-escape-sandbox"
                      srcDoc={buildSandboxedEmailDocument(selectedMessage.html_body, isDark)}
                      className="w-full min-h-[300px] sm:min-h-[340px] h-[48vh] border-0 bg-transparent rounded"
                    />
                  ) : (
                    <pre className="whitespace-pre-wrap break-words font-sans text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
                      {selectedMessage.text_body || selectedMessage.snippet || '(Empty message)'}
                    </pre>
                  )}
                </div>

                {/* Thread History */}
                {threadMessages.length > 0 && (
                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      Earlier in this thread ({threadMessages.length})
                    </p>
                    {threadMessages.map((tm) => (
                      <div
                        key={tm.id}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 space-y-2 bg-slate-50/50 dark:bg-slate-950/50"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-slate-800 dark:text-slate-200 break-words">
                            {tm.from_name || tm.from_email}
                          </span>
                          <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                            {formatFullMailDate(tm.date_sent)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words leading-relaxed">
                          {tm.text_body || tm.snippet}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </main>
      </div>

      {/* Keyboard Shortcuts Reference Popover */}
      {showShortcuts && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/45 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard shortcuts"
        >
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Keyboard className="w-4 h-4 text-[#0070F2]" />
                <span>Mail Keyboard Shortcuts</span>
              </div>
              <button
                type="button"
                onClick={() => setShowShortcuts(false)}
                className="p-1.5 rounded text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Close shortcuts"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
              {[
                ['/', 'Focus search'],
                ['c', 'Compose new email'],
                ['j / k', 'Next / previous thread'],
                ['r', 'Reply to open thread'],
                ['e', 'Archive open thread'],
                ['s', 'Star / unstar thread'],
                ['f', 'Flag / unflag thread'],
                ['x', 'Toggle bulk selection'],
                ['Esc', 'Clear search / selection'],
                ['?', 'Toggle this reference'],
              ].map(([key, desc]) => (
                <div key={key} className="flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-300">{desc}</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                    {key}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Mail Settings & E-Signature Drawer */}
      <MailSettingsDrawer
        isOpen={settingsOpen}
        initialTab={settingsInitialTab}
        accounts={accounts}
        activeAccountId={activeAccount?.id || ''}
        storageStatus={storageStatus}
        bootstrappingStorage={bootstrappingStorage}
        onBootstrapStorage={handleBootstrapStorage}
        onStorageStatusChange={setStorageStatus}
        onClose={() => setSettingsOpen(false)}
        onAccountsUpdated={(updatedAccounts, preferredId) => {
          setAccounts(updatedAccounts);
          if (preferredId !== undefined) {
            setActiveAccountId(preferredId);
          }
        }}
        onNotify={(notice) => setStatusNotice(notice)}
      />

      {/* Compose / Reply / Forward / Draft Modal */}
      <ComposeMailModal
        isOpen={composeOpen}
        mode={composeMode}
        accounts={accounts}
        activeAccountId={activeAccount?.id}
        sourceMessage={composeSource}
        onClose={() => setComposeOpen(false)}
        onSent={(_msg, meta) => {
          setComposeOpen(false);
          setStatusNotice({
            type: 'success',
            text: meta?.scheduled
              ? 'Email queued in Scheduled folder for automatic delivery.'
              : 'Email sent via cPanel SMTP and saved to Sent.',
          });
          void loadMessages({ keepSelection: true });
        }}
        onDraftSaved={() => {
          void loadMessages({ keepSelection: true });
        }}
        onOpenSignatureSettings={(accId) => {
          if (accId) setActiveAccountId(accId);
          setComposeOpen(false);
          openSettings('signature');
        }}
      />
    </div>
  );
};
