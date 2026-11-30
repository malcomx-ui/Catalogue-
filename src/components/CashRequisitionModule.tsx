import React, { useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  CheckCircle2,
  XCircle,
  Clock,
  Search,
  Bell,
  History,
  MessageSquare,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  Ban,
  Calendar,
  FileText,
  RefreshCw,
} from 'lucide-react';
import MkERequisitionForm from './requisition/MkERequisitionForm';
import {
  REQUISITION_STATUS_FILTER_TABS,
  type RequisitionStatusFilterKey,
  type ApproverDirectoryCandidate,
  type RequisitionStatus,
  type RequisitionStage,
  type ApprovalActionType,
  type ApprovalLogEntry,
  type CashRequisitionItem,
  type RequisitionNotification,
  type CreateCashRequisitionInput,
  loadLocalRequisitions,
  saveLocalRequisitions,
  loadLocalNotifications,
  saveLocalNotifications,
  formatRequisitionMoney,
  matchesRequisitionStatusFilter,
  normalizeRequisitionStatus,
  computeRequisitionCommitments,
  applyRequisitionDecision,
  fetchRequisitionsFromPocketBase,
  createRequisitionInPocketBase,
  updateRequisitionStatusInPocketBase,
} from '../lib/cashRequisitionStore';

export type {
  RequisitionStatus,
  RequisitionStage,
  ApprovalActionType,
  ApprovalLogEntry,
  CashRequisitionItem,
  RequisitionNotification,
  CreateCashRequisitionInput,
};

export interface CashRequisitionModuleProps {
  currentUserName: string;
  currentUserRole: string;
  currentUserId?: string;
  currentUserEmail?: string;
  activeBranchId?: string;
  activeBranch?: string;
  directoryUsers?: ApproverDirectoryCandidate[];
  standardItems?: string[];
  isApprover?: boolean;
  searchQuery?: string;
  compactHeader?: boolean;
  requisitions?: CashRequisitionItem[];
  notifications?: RequisitionNotification[];
  onRefreshRequisitions?: () => Promise<void> | void;
  onCreateRequisition?: (
    input: CreateCashRequisitionInput
  ) => Promise<CashRequisitionItem | null> | CashRequisitionItem | null;
  onApplyDecision?: (
    req: CashRequisitionItem,
    action: ApprovalActionType,
    reason: string
  ) =>
    | Promise<{ updated: CashRequisitionItem; notification: RequisitionNotification } | null>
    | { updated: CashRequisitionItem; notification: RequisitionNotification }
    | null;
  onMarkAllNotificationsRead?: () => void;
  onMarkNotificationRead?: (id: string) => void;
}

const STATUS_FILTERS = REQUISITION_STATUS_FILTER_TABS;

export default function CashRequisitionModule({
  currentUserName,
  currentUserRole,
  currentUserId,
  currentUserEmail,
  activeBranchId,
  activeBranch = 'Kampala Central (Head Office)',
  directoryUsers,
  standardItems,
  isApprover = true,
  searchQuery = '',
  compactHeader = false,
  requisitions: externalRequisitions,
  notifications: externalNotifications,
  onRefreshRequisitions,
  onCreateRequisition,
  onApplyDecision,
  onMarkAllNotificationsRead,
  onMarkNotificationRead,
}: CashRequisitionModuleProps) {
  const isControlled = Array.isArray(externalRequisitions);

  const [localRequisitions, setLocalRequisitions] = useState<CashRequisitionItem[]>(() =>
    loadLocalRequisitions()
  );
  const [localNotifications, setLocalNotifications] = useState<RequisitionNotification[]>(() =>
    loadLocalNotifications()
  );

  const requisitions = isControlled ? externalRequisitions! : localRequisitions;
  const notifications = externalNotifications ?? localNotifications;

  const [filterStatus, setFilterStatus] = useState<RequisitionStatusFilterKey>('All');
  const [localSearch, setLocalSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showNotifications, setShowNotifications] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Per-card decision comment & error state
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});
  const [decisionErrors, setDecisionErrors] = useState<Record<string, string>>({});
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (isControlled) return;
    saveLocalRequisitions(localRequisitions);
  }, [isControlled, localRequisitions]);

  useEffect(() => {
    if (externalNotifications) return;
    saveLocalNotifications(localNotifications);
  }, [externalNotifications, localNotifications]);

  useEffect(() => {
    if (isControlled) return;
    let active = true;
    fetchRequisitionsFromPocketBase().then((remote) => {
      if (!active || remote === null) return;
      setLocalRequisitions(remote);
    });
    return () => {
      active = false;
    };
  }, [isControlled]);

  const unreadCount = useMemo(
    () => notifications.filter((n) => n.unread).length,
    [notifications]
  );

  const combinedSearch = (localSearch || searchQuery || '').trim().toLowerCase();

  const filteredRequisitions = useMemo(() => {
    return requisitions.filter((item) => {
      const normalized = normalizeRequisitionStatus(item.status || item.stage);
      if (!matchesRequisitionStatusFilter(item, filterStatus)) return false;
      if (!combinedSearch) return true;
      const haystack = [
        item.referenceCode,
        item.activityName,
        item.activityInfo,
        item.feeNoteStatus,
        item.requesterName,
        item.branchId,
        item.branchName || item.branch,
        item.dateRequired,
        item.assignedApproverName,
        normalized,
        ...(item.budgetDetails || []).map((r) => `${r.content} ${r.standardItems}`),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(combinedSearch);
    });
  }, [requisitions, filterStatus, combinedSearch]);

  // Single shared commitment calculation: Declined and Canceled never count as active pending commitments
  const commitments = useMemo(
    () => computeRequisitionCommitments(requisitions),
    [requisitions]
  );

  async function handleRefresh() {
    setIsRefreshing(true);
    try {
      if (onRefreshRequisitions) {
        await onRefreshRequisitions();
      } else {
        const remote = await fetchRequisitionsFromPocketBase();
        if (remote !== null) {
          setLocalRequisitions(remote);
        }
      }
    } finally {
      setIsRefreshing(false);
    }
  }

  async function handleFormSubmit(input: CreateCashRequisitionInput): Promise<boolean> {
    setStatusBanner(null);
    if (onCreateRequisition) {
      const created = await onCreateRequisition(input);
      if (!created) return false;
      setExpandedId(created.id);
      setStatusBanner({
        type: 'success',
        text: `${created.referenceCode} submitted · Pending Approval (${formatRequisitionMoney(
          created.totalAmount,
          'UGX'
        )}).`,
      });
      return true;
    }

    const pbRes = await createRequisitionInPocketBase(input, requisitions);
    if (!pbRes.ok || !pbRes.requisition) {
      setStatusBanner({
        type: 'error',
        text: pbRes.error || 'Failed to submit requisition to PocketBase.',
      });
      return false;
    }

    setLocalRequisitions((prev) => [pbRes.requisition!, ...prev]);
    setExpandedId(pbRes.requisition.id);
    setStatusBanner({
      type: 'success',
      text: `${pbRes.requisition.referenceCode} submitted · Pending Approval (${formatRequisitionMoney(
        pbRes.requisition.totalAmount,
        'UGX'
      )}).`,
    });
    return true;
  }

  async function handleDecision(
    req: CashRequisitionItem,
    action: 'Approved' | 'Declined' | 'Canceled'
  ) {
    const note = (decisionNotes[req.id] || '').trim();
    if (action === 'Declined' && !note) {
      setDecisionErrors((prev) => ({
        ...prev,
        [req.id]: 'Decline reason is required.',
      }));
      return;
    }

    setDecisionErrors((prev) => {
      const next = { ...prev };
      delete next[req.id];
      return next;
    });
    setBusyId(req.id);

    try {
      if (onApplyDecision) {
        const result = await onApplyDecision(req, action, note);
        if (!result) return;
      } else {
        const pbRes = await updateRequisitionStatusInPocketBase(
          req,
          action,
          note,
          currentUserName,
          currentUserRole
        );

        if (!pbRes.ok || !pbRes.requisition) {
          setDecisionErrors((prev) => ({
            ...prev,
            [req.id]: pbRes.error || `Failed to mark requisition as ${action}.`,
          }));
          return;
        }

        const localNotif = applyRequisitionDecision(
          req,
          action,
          currentUserName,
          currentUserRole,
          note
        ).notification;

        setLocalRequisitions((prev) =>
          prev.map((item) => (item.id === req.id ? pbRes.requisition! : item))
        );
        setLocalNotifications((prev) => [localNotif, ...prev]);
      }

      setDecisionNotes((prev) => ({ ...prev, [req.id]: '' }));
      setConfirmCancelId(null);
      setStatusBanner({
        type: action === 'Approved' ? 'success' : 'warning',
        text: `${req.referenceCode} updated to ${action}.`,
      });
    } finally {
      setBusyId(null);
    }
  }

  function handleMarkAllRead() {
    if (onMarkAllNotificationsRead) {
      onMarkAllNotificationsRead();
    } else {
      setLocalNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));
    }
  }

  function handleMarkSingleRead(id: string) {
    if (onMarkNotificationRead) {
      onMarkNotificationRead(id);
    } else {
      setLocalNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, unread: false } : n))
      );
    }
  }

  function getStatusBadgeClass(status: RequisitionStatus) {
    switch (status) {
      case 'Pending Approval':
        return 'bg-[#FFF4E5] dark:bg-amber-950/60 text-[#C35500] dark:text-amber-300 border-[#FAD6A5] dark:border-amber-800/60';
      case 'Approved':
        return 'bg-[#EBF8EE] dark:bg-emerald-950/50 text-[#188918] dark:text-emerald-300 border-[#B7E4C0] dark:border-emerald-800/60';
      case 'Declined':
        return 'bg-[#FFEFEF] dark:bg-rose-950/60 text-[#AA0808] dark:text-rose-300 border-[#F7B9B9] dark:border-rose-800/60';
      case 'Canceled':
        return 'bg-[#F1F3F5] dark:bg-[#242C35] text-[#556B82] dark:text-[#A9B7C6] border-[#D9DFE6] dark:border-[#394553]';
    }
  }

  function renderStatusIcon(status: RequisitionStatus) {
    switch (status) {
      case 'Pending Approval':
        return <Clock className="w-3.5 h-3.5 shrink-0" />;
      case 'Approved':
        return <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />;
      case 'Declined':
        return <XCircle className="w-3.5 h-3.5 shrink-0" />;
      case 'Canceled':
        return <Ban className="w-3.5 h-3.5 shrink-0" />;
    }
  }

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          {compactHeader ? (
            <h2 className="text-base font-bold text-[#1D2D3E] dark:text-[#EAECEE] flex items-center gap-2">
              <Banknote className="w-4 h-4 text-[#0070F2]" />
              <span>MK eRequisition</span>
            </h2>
          ) : (
            <h1 className="text-xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] tracking-tight flex items-center gap-2">
              <Banknote className="w-5 h-5 text-[#0070F2]" />
              <span>MK eRequisition</span>
            </h1>
          )}
          <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
            Used for requesting activity funds
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] hover:border-[#0070F2] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#0070F2] ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>Sync</span>
          </button>

          <button
            type="button"
            onClick={() => setShowNotifications((prev) => !prev)}
            className="relative inline-flex items-center gap-2 px-3 py-2 rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] hover:border-[#0070F2] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] transition cursor-pointer"
          >
            <Bell className="w-4 h-4 text-[#0070F2]" />
            <span>Updates</span>
            {unreadCount > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-[#0070F2] text-white text-[10px] font-bold tabular-nums">
                {unreadCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Status Banner */}
      {statusBanner && (
        <div
          className={`flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-md border text-xs font-medium ${
            statusBanner.type === 'success'
              ? 'bg-[#EBF8EE] dark:bg-emerald-950/40 border-[#B7E4C0] dark:border-emerald-800/60 text-[#188918] dark:text-emerald-300'
              : statusBanner.type === 'warning'
              ? 'bg-[#FFF4E5] dark:bg-amber-950/40 border-[#FAD6A5] dark:border-amber-800/60 text-[#C35500] dark:text-amber-300'
              : 'bg-[#FFEFEF] dark:bg-rose-950/40 border-[#F7B9B9] dark:border-rose-800/60 text-[#AA0808] dark:text-rose-300'
          }`}
        >
          <span>{statusBanner.text}</span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="text-current opacity-70 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Notifications Drawer */}
      {showNotifications && (
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden shadow-xs">
          <div className="px-4 py-2.5 bg-[#F5F7FA] dark:bg-[#171C22] border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between">
            <span className="text-xs font-bold text-[#1D2D3E] dark:text-white">
              Requisition Updates ({notifications.length})
            </span>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={handleMarkAllRead}
                className="text-xs font-semibold text-[#0070F2] hover:underline cursor-pointer"
              >
                Mark all read
              </button>
            )}
          </div>
          {notifications.length === 0 ? (
            <div className="p-4 text-xs text-[#556B82] dark:text-[#8A9DB2]">
              No updates recorded.
            </div>
          ) : (
            <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] max-h-56 overflow-y-auto">
              {notifications.slice(0, 12).map((n) => (
                <div
                  key={n.id}
                  onClick={() => handleMarkSingleRead(n.id)}
                  className={`px-4 py-2.5 text-xs cursor-pointer transition ${
                    n.unread ? 'bg-[#EBF5FF]/60 dark:bg-[#0070F2]/10' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#1D2D3E] dark:text-white">
                      {n.referenceCode} · {normalizeRequisitionStatus(n.status)}
                    </span>
                    <span className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                      {n.timestamp}
                    </span>
                  </div>
                  <p className="text-[#556B82] dark:text-[#A9B7C6] mt-0.5">
                    {n.actorName}: {n.reason}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Active Commitments Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-3.5">
          <div className="text-xs font-medium text-[#556B82] dark:text-[#8A9DB2]">
            Pending Approval
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-xl font-bold text-[#C35500] dark:text-amber-300 tabular-nums">
              {commitments.pendingCommitmentCount}
            </span>
            <span className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
              {formatRequisitionMoney(commitments.pendingCommitmentUgx, 'UGX')}
            </span>
          </div>
        </div>
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-3.5">
          <div className="text-xs font-medium text-[#556B82] dark:text-[#8A9DB2]">Approved</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-xl font-bold text-[#188918] dark:text-emerald-300 tabular-nums">
              {commitments.counts.Approved}
            </span>
            <span className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
              {formatRequisitionMoney(commitments.approvedUgx, 'UGX')}
            </span>
          </div>
        </div>
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-3.5">
          <div className="text-xs font-medium text-[#556B82] dark:text-[#8A9DB2]">Declined</div>
          <div className="mt-1 text-xl font-bold text-[#AA0808] dark:text-rose-300 tabular-nums">
            {commitments.counts.Declined}
          </div>
        </div>
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-3.5">
          <div className="text-xs font-medium text-[#556B82] dark:text-[#8A9DB2]">
            Withdrawn / Canceled
          </div>
          <div className="mt-1 text-xl font-bold text-[#556B82] dark:text-[#A9B7C6] tabular-nums">
            {commitments.counts.Canceled}
          </div>
        </div>
      </div>

      {/* Main Split: MK eRequisition Form + Requisition Queue */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-5">
          <MkERequisitionForm
            requesterName={currentUserName}
            requesterRole={currentUserRole}
            requesterId={currentUserId}
            requesterEmail={currentUserEmail}
            branchId={activeBranchId}
            branch={activeBranch}
            directoryUsers={directoryUsers}
            standardItems={standardItems}
            onSubmit={handleFormSubmit}
          />
        </div>

        <div className="xl:col-span-7 space-y-3.5">
          {/* Status Sub-Tabs & Search (aligned with Leave Requests layout) */}
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-3.5 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="eRequisition status filters">
                {STATUS_FILTERS.map((tab) => {
                  const isActive = filterStatus === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setFilterStatus(tab.key)}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                        isActive
                          ? 'bg-[#0070F2] text-white'
                          : 'bg-[#F5F6F7] dark:bg-[#171C22] text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#EBEEF2] dark:hover:bg-[#24394E]/40 hover:text-[#1D2D3E] dark:hover:text-white'
                      }`}
                    >
                      {tab.label} ({commitments.counts[tab.key]})
                    </button>
                  );
                })}
              </div>

              <div className="relative w-full sm:w-56 shrink-0">
                <Search className="w-3.5 h-3.5 text-[#556B82] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={localSearch}
                  onChange={(e) => setLocalSearch(e.target.value)}
                  placeholder="Search requisitions"
                  className="w-full pl-8 pr-3 py-1.5 rounded-md border border-[#BCC6D2] dark:border-[#394553] bg-white dark:bg-[#171C22] text-xs text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
                />
              </div>
            </div>
          </div>

          {/* Requisition Cards */}
          {filteredRequisitions.length === 0 ? (
            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-8 text-center">
              <Banknote className="w-8 h-8 text-[#98A6B5] mx-auto mb-2" />
              <p className="text-sm font-semibold text-[#1D2D3E] dark:text-white">
                No requisitions found
              </p>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-1">
                {filterStatus === 'All'
                  ? 'Submit an MK eRequisition form to request activity funds.'
                  : `No requisitions match the ${
                      STATUS_FILTERS.find((t) => t.key === filterStatus)?.label || filterStatus
                    } filter.`}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredRequisitions.map((req) => {
                const status = normalizeRequisitionStatus(req.status || req.stage);
                const isExpanded = expandedId === req.id;
                const isPending = status === 'Pending Approval';
                const cardError = decisionErrors[req.id];
                const isBusy = busyId === req.id;
                const assignedIdMatch = Boolean(
                  currentUserId &&
                    req.assignedApproverId &&
                    req.assignedApproverId.trim().toLowerCase() === currentUserId.trim().toLowerCase()
                );
                const assignedNameMatch = Boolean(
                  currentUserName &&
                    req.assignedApproverName &&
                    req.assignedApproverName.trim().toLowerCase() === currentUserName.trim().toLowerCase()
                );
                const isRequesterSelf = Boolean(
                  (currentUserId &&
                    req.requesterId &&
                    req.requesterId.trim().toLowerCase() === currentUserId.trim().toLowerCase()) ||
                    (currentUserEmail &&
                      req.requesterEmail &&
                      req.requesterEmail.trim().toLowerCase() === currentUserEmail.trim().toLowerCase())
                );
                const cardCanApprove = Boolean(
                  isApprover || (!isRequesterSelf && (assignedIdMatch || assignedNameMatch))
                );

                return (
                  <article
                    key={req.id}
                    className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]"
                  >
                    {/* Card Header */}
                    <div className="p-4 space-y-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-mono font-bold text-[#0070F2] dark:text-[#4DB1FF]">
                              {req.referenceCode}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border text-[11px] font-semibold ${getStatusBadgeClass(
                                status
                              )}`}
                            >
                              {renderStatusIcon(status)}
                              <span>{status}</span>
                            </span>
                            {req.feeNoteStatus && (
                              <span className="inline-flex items-center gap-1 text-[#556B82] dark:text-[#8A9DB2]">
                                <FileText className="w-3 h-3" />
                                <span>Fee note: {req.feeNoteStatus}</span>
                              </span>
                            )}
                          </div>

                          <h3 className="text-sm font-bold text-[#1D2D3E] dark:text-white">
                            {req.activityName || req.purpose}
                          </h3>

                          {req.activityInfo && (
                            <p className="text-xs text-[#556B82] dark:text-[#A9B7C6]">
                              {req.activityInfo}
                            </p>
                          )}
                        </div>

                        <div className="text-right shrink-0">
                          <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                            Total Amount in UGX
                          </div>
                          <div className="text-base font-bold text-[#1D2D3E] dark:text-white tabular-nums">
                            {formatRequisitionMoney(req.totalAmount ?? req.amount, 'UGX')}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E5E8EC] dark:border-[#2E3742] text-xs text-[#556B82] dark:text-[#8A9DB2]">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span>
                            Requester:{' '}
                            <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">
                              {req.requesterName}
                            </strong>
                          </span>
                          <span>
                            {req.branchName || req.branch} ({req.branchId})
                          </span>
                          {req.assignedApproverName && (
                            <span>
                              Approver:{' '}
                              <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">
                                {req.assignedApproverName}
                              </strong>
                            </span>
                          )}
                          {req.dateRequired && (
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <Calendar className="w-3.5 h-3.5" />
                              <span>Date required: {req.dateRequired}</span>
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : req.id)}
                          className="inline-flex items-center gap-1 font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer"
                        >
                          <span>
                            {isExpanded
                              ? 'Hide details'
                              : isPending && cardCanApprove
                              ? `Review & Budget details (${req.budgetDetails?.length || 1})`
                              : `Budget details (${req.budgetDetails?.length || 1})`}
                          </span>
                          {isExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Expanded Budget Details + Approval Process */}
                    {isExpanded && (
                      <div className="border-t border-[#E5E8EC] dark:border-[#2E3742] bg-[#F8FAFC] dark:bg-[#171C22] p-4 space-y-4">
                        <div className="space-y-1.5">
                          <h4 className="text-xs font-bold uppercase tracking-wider text-[#1D2D3E] dark:text-[#EAECEE]">
                            Budget details
                          </h4>
                          <div className="overflow-x-auto rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A]">
                            <table className="w-full text-xs text-left">
                              <thead className="bg-[#F5F7FA] dark:bg-[#222933] text-[#556B82] dark:text-[#A9B7C6] border-b border-[#E5E8EC] dark:border-[#2E3742]">
                                <tr>
                                  <th className="px-3 py-2 font-semibold">#</th>
                                  <th className="px-3 py-2 font-semibold">Content</th>
                                  <th className="px-3 py-2 font-semibold">Standard items</th>
                                  <th className="px-3 py-2 font-semibold text-right">
                                    Amount in UGX
                                  </th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
                                {(req.budgetDetails || []).map((row, idx) => (
                                  <tr key={row.id || idx}>
                                    <td className="px-3 py-2 text-[#556B82] tabular-nums">
                                      {idx + 1}
                                    </td>
                                    <td className="px-3 py-2 text-[#1D2D3E] dark:text-[#EAECEE]">
                                      {row.content || '—'}
                                    </td>
                                    <td className="px-3 py-2 text-[#556B82] dark:text-[#A9B7C6]">
                                      {row.standardItems || '—'}
                                    </td>
                                    <td className="px-3 py-2 text-right font-semibold text-[#1D2D3E] dark:text-white tabular-nums">
                                      {formatRequisitionMoney(row.amount, 'UGX')}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                              <tfoot className="bg-[#EBF5FF]/60 dark:bg-[#0070F2]/10 border-t border-[#D9DFE6] dark:border-[#2E3742]">
                                <tr>
                                  <td
                                    colSpan={3}
                                    className="px-3 py-2 font-bold text-[#1D2D3E] dark:text-white"
                                  >
                                    Total Amount in UGX
                                  </td>
                                  <td className="px-3 py-2 text-right font-bold text-[#0057D2] dark:text-[#4DB1FF] tabular-nums">
                                    {formatRequisitionMoney(req.totalAmount ?? req.amount, 'UGX')}
                                  </td>
                                </tr>
                              </tfoot>
                            </table>
                          </div>
                        </div>

                        {/* Approval Process Controls */}
                        <div className="space-y-2.5">
                          <h4 className="text-xs font-bold uppercase tracking-wider text-[#1D2D3E] dark:text-[#EAECEE]">
                            Approval Process
                          </h4>

                          {status === 'Declined' && (req.declineReason || req.approverNote) && (
                            <div className="p-3 rounded-md bg-[#FFEFEF] dark:bg-rose-950/40 border border-[#F7B9B9] dark:border-rose-800/60 text-xs text-[#AA0808] dark:text-rose-300">
                              <strong>Decline reason:</strong>{' '}
                              {req.declineReason || req.approverNote}
                            </div>
                          )}

                          {status === 'Canceled' && req.cancelReason && (
                            <div className="p-3 rounded-md bg-[#F1F3F5] dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#394553] text-xs text-[#556B82] dark:text-[#A9B7C6]">
                              <strong>Cancel note:</strong> {req.cancelReason}
                            </div>
                          )}

                          {status === 'Approved' && req.approverNote && (
                            <div className="p-3 rounded-md bg-[#EBF8EE] dark:bg-emerald-950/40 border border-[#B7E4C0] dark:border-emerald-800/60 text-xs text-[#188918] dark:text-emerald-300">
                              <strong>Approval note:</strong> {req.approverNote}
                            </div>
                          )}

                          {isPending && (
                            <div className="rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] p-3 space-y-2.5">
                              {cardCanApprove && (
                                <div>
                                  <label
                                    htmlFor={`decision-note-${req.id}`}
                                    className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
                                  >
                                    Decision comment / Decline reason
                                  </label>
                                  <textarea
                                    id={`decision-note-${req.id}`}
                                    rows={2}
                                    value={decisionNotes[req.id] || ''}
                                    onChange={(e) => {
                                      setDecisionNotes((prev) => ({
                                        ...prev,
                                        [req.id]: e.target.value,
                                      }));
                                      if (cardError) {
                                        setDecisionErrors((prev) => {
                                          const next = { ...prev };
                                          delete next[req.id];
                                          return next;
                                        });
                                      }
                                    }}
                                    placeholder="Decline reason (required to decline) or approval comment"
                                    className="w-full px-3 py-2 rounded-md border border-[#BCC6D2] dark:border-[#394553] bg-white dark:bg-[#171C22] text-xs text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
                                  />
                                </div>
                              )}

                              {cardError && (
                                <div className="flex items-center gap-1.5 text-xs font-medium text-[#AA0808] dark:text-rose-400">
                                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                  <span>{cardError}</span>
                                </div>
                              )}

                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  {cardCanApprove && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleDecision(req, 'Approved')}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#188918] hover:bg-[#136E13] disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                                      >
                                        <CheckCircle2 className="w-3.5 h-3.5" />
                                        <span>Approve</span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleDecision(req, 'Declined')}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#AA0808] hover:bg-[#8B0606] disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                                      >
                                        <XCircle className="w-3.5 h-3.5" />
                                        <span>Decline</span>
                                      </button>
                                    </>
                                  )}
                                </div>

                                {confirmCancelId === req.id ? (
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => handleDecision(req, 'Canceled')}
                                      className="px-2.5 py-1.5 rounded-md bg-[#556B82] hover:bg-[#3F5368] text-white text-xs font-semibold cursor-pointer"
                                    >
                                      Confirm Cancel
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmCancelId(null)}
                                      className="px-2.5 py-1.5 rounded-md border border-[#BCC6D2] text-xs font-semibold text-[#556B82] cursor-pointer"
                                    >
                                      Keep
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setConfirmCancelId(req.id)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#BCC6D2] dark:border-[#394553] text-xs font-semibold text-[#556B82] dark:text-[#A9B7C6] hover:text-[#1D2D3E] dark:hover:text-white cursor-pointer"
                                  >
                                    <Ban className="w-3.5 h-3.5" />
                                    <span>Cancel Request</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          )}

                          {/* Audit Trail */}
                          {Array.isArray(req.logs) && req.logs.length > 0 && (
                            <div className="space-y-1.5">
                              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2]">
                                <History className="w-3.5 h-3.5" />
                                <span>History</span>
                              </div>
                              <div className="space-y-1.5">
                                {req.logs.map((log) => (
                                  <div
                                    key={log.id}
                                    className="px-3 py-2 rounded bg-white dark:bg-[#1D232A] border border-[#E5E8EC] dark:border-[#2E3742] text-xs"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-semibold text-[#1D2D3E] dark:text-white">
                                        {log.action} · {log.actorName} ({log.actorRole})
                                      </span>
                                      <span className="text-[11px] text-[#556B82] tabular-nums">
                                        {log.timestamp}
                                      </span>
                                    </div>
                                    {log.reason && (
                                      <p className="text-[#556B82] dark:text-[#A9B7C6] mt-0.5 flex items-start gap-1">
                                        <MessageSquare className="w-3 h-3 mt-0.5 shrink-0" />
                                        <span>{log.reason}</span>
                                      </p>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
