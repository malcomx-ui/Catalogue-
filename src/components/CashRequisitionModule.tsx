import React, { useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  BarChart3,
  Settings2,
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
  Download,
  Plus,
  X,
} from 'lucide-react';
import MkERequisitionForm from './requisition/MkERequisitionForm';
import { pb } from '../lib/pocketbase';
import {
  FEE_NOTE_STATUS_OPTIONS,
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
  getConfiguredRequisitionStandardItems,
  sanitizeRequisitionStandardItems,
  getAvailableRequisitionYears,
  doesRequisitionMatchYear,
  exportRequisitionReportToCsv,
  loadLocalRequisitions,
  saveLocalRequisitions,
  loadLocalNotifications,
  saveLocalNotifications,
  formatRequisitionMoney,
  matchesRequisitionStatusFilter,
  normalizeRequisitionStatus,
  resolveRequisitionItemStatus,
  computeRequisitionCommitments,
  applyRequisitionDecision,
  buildSubmissionRequisitionNotification,
  canUserApproveRequisition,
  hasRequisitionSuperAdminParityAccess,
  isRequisitionNotificationForUser,
  isRequisitionVisibleInApproverQueue,
  synthesizePendingRequisitionNotifications,
  requisitionBelongsToStaff,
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

export type RequisitionSectionView = 'requests' | 'report' | 'policies';

export interface CashRequisitionModuleProps {
  currentUserName: string;
  currentUserRole: string;
  currentUserRawRole?: string;
  currentUserRoleId?: string;
  currentUserId?: string;
  currentUserEmployeeId?: string;
  currentUserEmail?: string;
  activeBranchId?: string;
  activeBranch?: string;
  directoryUsers?: ApproverDirectoryCandidate[];
  standardItems?: string[];
  isApprover?: boolean;
  searchQuery?: string;
  compactHeader?: boolean;
  initialView?: RequisitionSectionView;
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
  currentUserRawRole,
  currentUserRoleId,
  currentUserId,
  currentUserEmployeeId,
  currentUserEmail,
  activeBranchId,
  activeBranch = 'Kampala Central (Head Office)',
  directoryUsers,
  standardItems,
  isApprover = true,
  searchQuery = '',
  initialView,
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

  const pbAuthRecord = (pb?.authStore?.record as Record<string, any> | null) || null;
  const effectiveIsApprover = useMemo(
    () =>
      Boolean(
        isApprover ||
          hasRequisitionSuperAdminParityAccess(
            {
              id: currentUserId || pbAuthRecord?.id || null,
              userId: currentUserId || pbAuthRecord?.id || null,
              employeeId: currentUserEmployeeId || pbAuthRecord?.employee_id || null,
              email: currentUserEmail || pbAuthRecord?.email || null,
              name: currentUserName || pbAuthRecord?.name || pbAuthRecord?.full_name || null,
              role: currentUserRawRole || pbAuthRecord?.role || currentUserRole || null,
              roleId: currentUserRoleId || pbAuthRecord?.role_id || null,
              roleTitle: currentUserRole || pbAuthRecord?.role_title || null,
              jobTitle: pbAuthRecord?.job_title || null,
              isSuperAdmin: Boolean(pbAuthRecord?.is_super_admin),
            },
            directoryUsers
          )
      ),
    [
      isApprover,
      currentUserId,
      currentUserEmployeeId,
      currentUserEmail,
      currentUserName,
      currentUserRawRole,
      currentUserRoleId,
      currentUserRole,
      pbAuthRecord,
      directoryUsers,
    ]
  );

  const cardApprovalActor = useMemo(
    () => ({
      id: currentUserId || pbAuthRecord?.id,
      userId: currentUserId || pbAuthRecord?.id,
      employeeId: currentUserEmployeeId || pbAuthRecord?.employee_id,
      email: currentUserEmail || pbAuthRecord?.email,
      name: currentUserName || pbAuthRecord?.name || pbAuthRecord?.full_name,
      role: currentUserRawRole || pbAuthRecord?.role || currentUserRole,
      roleId: currentUserRoleId || pbAuthRecord?.role_id,
      roleTitle: currentUserRole,
      isApproverRole: effectiveIsApprover,
      directoryUsers,
    }),
    [
      currentUserId,
      currentUserEmployeeId,
      currentUserEmail,
      currentUserName,
      currentUserRawRole,
      currentUserRoleId,
      currentUserRole,
      effectiveIsApprover,
      pbAuthRecord,
      directoryUsers,
    ]
  );

  const scopedRequisitions = useMemo(
    () =>
      requisitions.filter(
        (item) =>
          isRequisitionVisibleInApproverQueue(item, cardApprovalActor) ||
          requisitionBelongsToStaff(item, {
            id: cardApprovalActor.id,
            userId: cardApprovalActor.userId,
            employeeId: cardApprovalActor.employeeId,
            email: cardApprovalActor.email,
            name: cardApprovalActor.name,
          })
      ),
    [requisitions, cardApprovalActor]
  );

  const currentYear = useMemo(() => new Date().getFullYear(), []);
  const availableYears = useMemo(
    () => getAvailableRequisitionYears(scopedRequisitions, currentYear),
    [scopedRequisitions, currentYear]
  );

  const [sectionView, setSectionView] = useState<RequisitionSectionView>(
    initialView || 'requests'
  );
  useEffect(() => {
    if (initialView) {
      setSectionView(initialView);
    }
  }, [initialView]);

  const [filterStatus, setFilterStatus] = useState<RequisitionStatusFilterKey>('All');
  const [requestsYearFilter, setRequestsYearFilter] = useState<number | 'ALL'>('ALL');
  const [reportYear, setReportYear] = useState<number>(currentYear);
  const [reportSearch, setReportSearch] = useState<string>('');
  const [reportStandardItemFilter, setReportStandardItemFilter] = useState<string>('ALL');

  const [localSearch, setLocalSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showNotifications, setShowNotifications] = useState(false);
  const [isNewModalOpen, setIsNewModalOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Per-row decision comment & error state
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});
  const [decisionErrors, setDecisionErrors] = useState<Record<string, string>>({});
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  const activeStandardItems = useMemo(
    () =>
      Array.isArray(standardItems) && standardItems.length > 0
        ? sanitizeRequisitionStandardItems(standardItems)
        : getConfiguredRequisitionStandardItems(),
    [standardItems]
  );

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
    fetchRequisitionsFromPocketBase({
      requesterId: currentUserId || currentUserEmployeeId,
      requesterIds: [currentUserId, currentUserEmployeeId],
      requesterEmail: currentUserEmail,
      requesterName: currentUserName,
      onPreliminary: (preliminary) => {
        if (active) setLocalRequisitions(preliminary);
      },
    }).then((remote) => {
      if (!active || remote === null) return;
      setLocalRequisitions(remote);
    });
    return () => {
      active = false;
    };
  }, [isControlled, currentUserId, currentUserEmployeeId, currentUserEmail, currentUserName]);

  const scopedNotifications = useMemo(
    () =>
      synthesizePendingRequisitionNotifications(requisitions, notifications).filter((n) =>
        isRequisitionNotificationForUser(n, {
          ...cardApprovalActor,
          includeRequesterOnSubmission: true,
        })
      ),
    [requisitions, notifications, cardApprovalActor]
  );

  const unreadCount = useMemo(
    () => scopedNotifications.filter((n) => n.unread).length,
    [scopedNotifications]
  );

  const combinedSearch = (localSearch || searchQuery || '').trim().toLowerCase();

  const yearAndSearchRequisitions = useMemo(() => {
    return scopedRequisitions.filter((item) => {
      if (!doesRequisitionMatchYear(item, requestsYearFilter)) return false;
      if (!combinedSearch) return true;
      const normalized = resolveRequisitionItemStatus(item);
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
        item.assignedApproverEmail,
        item.ccPartnerName,
        item.ccPartnerEmail,
        ...(item.notifiedRecipients || []).map((r) => `${r.name} ${r.email || ''}`),
        normalized,
        ...(item.budgetDetails || []).map((r) => `${r.content} ${r.standardItems}`),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(combinedSearch);
    });
  }, [scopedRequisitions, requestsYearFilter, combinedSearch]);

  const statusFilterCounts = useMemo(
    () => computeRequisitionCommitments(yearAndSearchRequisitions).counts,
    [yearAndSearchRequisitions]
  );

  const filteredRequisitions = useMemo(() => {
    return yearAndSearchRequisitions.filter((item) =>
      matchesRequisitionStatusFilter(item, filterStatus)
    );
  }, [yearAndSearchRequisitions, filterStatus]);

  // Report sub-view scoped by reportYear + optional search/standard item
  const reportYearRequisitions = useMemo(
    () => scopedRequisitions.filter((item) => doesRequisitionMatchYear(item, reportYear)),
    [scopedRequisitions, reportYear]
  );

  const filteredReportRequisitions = useMemo(() => {
    const q = reportSearch.trim().toLowerCase();
    return reportYearRequisitions.filter((item) => {
      if (reportStandardItemFilter !== 'ALL') {
        const hasItem = (item.budgetDetails || []).some(
          (row) =>
            String(row.standardItems || '').trim().toLowerCase() ===
            reportStandardItemFilter.toLowerCase()
        );
        if (!hasItem) return false;
      }
      if (!q) return true;
      const haystack = [
        item.referenceCode,
        item.requesterName,
        item.branchName || item.branch,
        item.activityName || item.purpose,
        item.feeNoteStatus,
        ...(item.budgetDetails || []).map((r) => `${r.content} ${r.standardItems}`),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [reportYearRequisitions, reportStandardItemFilter, reportSearch]);

  // Single shared commitment calculation: Declined, Withdrawn, and Canceled never count as active pending commitments
  const reportCommitments = useMemo(
    () => computeRequisitionCommitments(filteredReportRequisitions),
    [filteredReportRequisitions]
  );

  const standardItemBreakdown = useMemo(() => {
    const map = new Map<
      string,
      {
        label: string;
        lineCount: number;
        pendingUgx: number;
        approvedUgx: number;
        excludedUgx: number;
      }
    >();

    for (const std of activeStandardItems) {
      map.set(std.toLowerCase(), {
        label: std,
        lineCount: 0,
        pendingUgx: 0,
        approvedUgx: 0,
        excludedUgx: 0,
      });
    }

    for (const item of filteredReportRequisitions) {
      const status = resolveRequisitionItemStatus(item);
      const rows =
        Array.isArray(item.budgetDetails) && item.budgetDetails.length > 0
          ? item.budgetDetails
          : [
              {
                id: 'row-1',
                content: item.activityName || item.purpose,
                standardItems: 'Other / Unassigned',
                amount: Number(item.totalAmount ?? item.amount ?? 0) || 0,
              },
            ];

      for (const row of rows) {
        const label = String(row.standardItems || '').trim() || 'Other / Unassigned';
        if (
          reportStandardItemFilter !== 'ALL' &&
          label.toLowerCase() !== reportStandardItemFilter.toLowerCase()
        ) {
          continue;
        }
        const key = label.toLowerCase();
        const existing = map.get(key) || {
          label,
          lineCount: 0,
          pendingUgx: 0,
          approvedUgx: 0,
          excludedUgx: 0,
        };
        const amt = Number(row.amount || 0) || 0;
        existing.lineCount += 1;
        if (status === 'Pending Approval') {
          existing.pendingUgx += amt;
        } else if (status === 'Approved') {
          existing.approvedUgx += amt;
        } else {
          // Declined, Withdrawn, and Canceled are excluded from active commitments
          existing.excludedUgx += amt;
        }
        map.set(key, existing);
      }
    }

    return Array.from(map.values()).filter(
      (row) =>
        reportStandardItemFilter === 'ALL' ||
        row.label.toLowerCase() === reportStandardItemFilter.toLowerCase()
    );
  }, [activeStandardItems, filteredReportRequisitions, reportStandardItemFilter]);

  async function handleRefresh() {
    setIsRefreshing(true);
    try {
      if (onRefreshRequisitions) {
        await onRefreshRequisitions();
      } else {
        const remote = await fetchRequisitionsFromPocketBase({
          requesterId: currentUserId || currentUserEmployeeId,
          requesterIds: [currentUserId, currentUserEmployeeId],
          requesterEmail: currentUserEmail,
          requesterName: currentUserName,
        });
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
      setIsNewModalOpen(false);
      setSectionView('requests');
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

    const subNotif = buildSubmissionRequisitionNotification(pbRes.requisition);
    setLocalRequisitions((prev) => [pbRes.requisition!, ...prev]);
    setLocalNotifications((prev) => [subNotif, ...prev.filter((n) => n.id !== subNotif.id)]);
    setIsNewModalOpen(false);
    setSectionView('requests');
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
    const currentStatus = resolveRequisitionItemStatus(req);
    if (currentStatus !== 'Pending Approval') {
      setDecisionErrors((prev) => ({
        ...prev,
        [req.id]:
          currentStatus === 'Approved'
            ? 'Approved requisitions cannot be withdrawn, edited, or deleted. Only pending requests can be withdrawn.'
            : `Only pending requisitions can be ${action === 'Canceled' ? 'withdrawn' : 'updated'}.`,
      }));
      return;
    }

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
          note,
          {
            id: currentUserId || pbAuthRecord?.id,
            employeeId: currentUserEmployeeId || pbAuthRecord?.employee_id,
            email: currentUserEmail || pbAuthRecord?.email,
          }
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
        text: `${req.referenceCode} updated to ${action === 'Canceled' ? 'Withdrawn' : action}.`,
      });
    } finally {
      setBusyId(null);
    }
  }

  function handleMarkAllRead() {
    if (onMarkAllNotificationsRead) {
      onMarkAllNotificationsRead();
    } else {
      const scopedIds = new Set(scopedNotifications.map((n) => n.id));
      setLocalNotifications((prev) =>
        prev.map((n) => (scopedIds.has(n.id) ? { ...n, unread: false } : n))
      );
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

  function getStatusPillClasses(status: RequisitionStatus) {
    switch (status) {
      case 'Pending Approval':
        return 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70';
      case 'Approved':
        return 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70';
      case 'Declined':
        return 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/70';
      case 'Canceled':
        return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700';
    }
  }

  function getDisplayStatusLabel(status: RequisitionStatus): string {
    return status === 'Canceled' ? 'Withdrawn' : status;
  }

  return (
    <div className="space-y-4">
      {/* Sub-navigation bar inside eRequisition (matches Leave Requests layout hierarchy) */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-2.5 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="eRequisition views"
        >
          <button
            type="button"
            role="tab"
            aria-selected={sectionView === 'requests'}
            onClick={() => setSectionView('requests')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
              sectionView === 'requests'
                ? 'bg-[#0070F2] text-white'
                : 'text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
            }`}
          >
            <Banknote className="w-3.5 h-3.5" />
            <span>Requests &amp; Approvals ({requisitions.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={sectionView === 'report'}
            onClick={() => setSectionView('report')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
              sectionView === 'report'
                ? 'bg-[#0070F2] text-white'
                : 'text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>Commitments &amp; Spend Report</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={sectionView === 'policies'}
            onClick={() => setSectionView('policies')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
              sectionView === 'policies'
                ? 'bg-[#0070F2] text-white'
                : 'text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
            }`}
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>Standard Items &amp; Rules ({activeStandardItems.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] hover:bg-[#EBEEF2] dark:hover:bg-[#24394E]/40 border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-slate-200 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#0070F2] ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>Sync</span>
          </button>

          <button
            type="button"
            onClick={() => setShowNotifications((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1D2D3E] hover:bg-[#15222E] dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-semibold transition cursor-pointer"
          >
            <Bell className="w-3.5 h-3.5 text-white" />
            <span>Updates</span>
            {unreadCount > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-[#0070F2] text-white text-[10px] font-bold tabular-nums">
                {unreadCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setIsNewModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-white" />
            <span>New eRequisition</span>
          </button>
        </div>
      </div>

      {/* Status Banner */}
      {statusBanner && (
        <div
          className={`flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border text-xs font-medium ${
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

      {/* Updates Drawer */}
      {showNotifications && (
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
          <div className="px-4 py-2.5 bg-[#F5F7FA] dark:bg-[#171C22] border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between">
            <span className="text-xs font-bold text-[#1D2D3E] dark:text-white">
              Requisition Updates ({scopedNotifications.length})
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
          {scopedNotifications.length === 0 ? (
            <div className="p-4 text-xs text-[#556B82] dark:text-[#8A9DB2]">
              No updates recorded.
            </div>
          ) : (
            <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] max-h-56 overflow-y-auto">
              {scopedNotifications.slice(0, 12).map((n) => (
                <div
                  key={n.id}
                  onClick={() => handleMarkSingleRead(n.id)}
                  className={`px-4 py-2.5 text-xs cursor-pointer transition ${
                    n.unread ? 'bg-[#EBF5FF]/60 dark:bg-[#0070F2]/10' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#1D2D3E] dark:text-white">
                      {n.referenceCode} · {getDisplayStatusLabel(normalizeRequisitionStatus(n.status))}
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

      {/* SUB-VIEW 1: REQUESTS & APPROVALS (mirrors Leave Requests exact card + filter layout) */}
      {sectionView === 'requests' && (
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
          <div className="p-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex flex-wrap items-center justify-between gap-3">
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="tablist"
              aria-label="eRequisition status filters"
            >
              {STATUS_FILTERS.map((tab) => {
                const isActive = filterStatus === tab.key;
                const tabCount = statusFilterCounts[tab.key] ?? 0;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setFilterStatus(tab.key)}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer tabular-nums ${
                      isActive
                        ? 'bg-[#0070F2] text-white'
                        : 'bg-[#F5F6F7] dark:bg-[#171C22] text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#EBEEF2] dark:hover:bg-[#24394E]/40'
                    }`}
                  >
                    {tab.label} ({tabCount})
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="relative w-48">
                <Search className="w-3.5 h-3.5 text-[#556B82] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={localSearch}
                  onChange={(e) => setLocalSearch(e.target.value)}
                  placeholder="Search requisitions..."
                  className="w-full pl-8 pr-2.5 py-1.5 rounded-md bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-xs text-[#1D2D3E] dark:text-slate-100 focus:outline-none focus:border-[#0070F2]"
                />
              </div>

              <label
                htmlFor="hr-requisitions-year"
                className="font-semibold text-[#556B82] dark:text-[#8A9DB2]"
              >
                Year:
              </label>
              <select
                id="hr-requisitions-year"
                value={requestsYearFilter}
                onChange={(e) =>
                  setRequestsYearFilter(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))
                }
                className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-2.5 py-1.5 text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 focus:outline-none focus:border-[#0070F2]"
              >
                <option value="ALL">All Years (History)</option>
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr} {yr === currentYear ? '(Current)' : '(Archive)'}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {filteredRequisitions.length === 0 ? (
            <div className="py-14 px-6 text-center space-y-2">
              <Clock className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                No requisitions found
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {requestsYearFilter !== 'ALL'
                  ? `No requisition records match ${requestsYearFilter} with the selected status filter.`
                  : filterStatus === 'All'
                  ? 'Submit an MK eRequisition to track activity funds and approvals.'
                  : `No requisition records match the ${
                      STATUS_FILTERS.find((t) => t.key === filterStatus)?.label || filterStatus
                    } status filter.`}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Requester &amp; Ref</th>
                    <th className="py-3 px-4 font-semibold">Activity &amp; Purpose</th>
                    <th className="py-3 px-4 font-semibold">Budget &amp; Date Required</th>
                    <th className="py-3 px-4 font-semibold text-right">Total Amount (UGX)</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Decision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredRequisitions.map((req) => {
                    const status = resolveRequisitionItemStatus(req);
                    const displayStatus = getDisplayStatusLabel(status);
                    const isExpanded = expandedId === req.id;
                    const isPending = status === 'Pending Approval';
                    const cardError = decisionErrors[req.id];
                    const isBusy = busyId === req.id;
                    const cardCanApprove = canUserApproveRequisition(req, cardApprovalActor);

                    const standardItemsSummary = Array.from(
                      new Set(
                        (req.budgetDetails || [])
                          .map((r) => String(r.standardItems || '').trim())
                          .filter(Boolean)
                      )
                    ).join(', ');

                    const statusSubNote =
                      status === 'Declined'
                        ? req.declineReason || req.approverNote || 'Declined by approver'
                        : status === 'Canceled'
                        ? req.cancelReason || 'Withdrawn by requester'
                        : status === 'Approved'
                        ? req.approverNote || `Approved · ${req.assignedApproverName || 'Approver'}`
                        : `Assigned to ${req.assignedApproverName || 'Managing Partner'}`;

                    return (
                      <React.Fragment key={req.id}>
                        <tr className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors">
                          <td className="py-3.5 px-4 align-top">
                            <div className="font-mono font-bold text-[#0070F2] dark:text-[#4DB1FF]">
                              {req.referenceCode}
                            </div>
                            <div className="font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                              {req.requesterName}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {req.branchName || req.branch} ({req.branchId})
                            </div>
                          </td>

                          <td className="py-3.5 px-4 align-top max-w-xs">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {req.activityName || req.purpose}
                            </div>
                            {req.activityInfo && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                                {req.activityInfo}
                              </div>
                            )}
                            {req.feeNoteStatus && (
                              <div className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                                <FileText className="w-3 h-3" />
                                <span>Fee note: {req.feeNoteStatus}</span>
                              </div>
                            )}
                          </td>

                          <td className="py-3.5 px-4 align-top">
                            <div className="font-semibold text-slate-800 dark:text-slate-200">
                              {req.budgetDetails?.length || 1}{' '}
                              {(req.budgetDetails?.length || 1) === 1 ? 'line item' : 'line items'}
                            </div>
                            {standardItemsSummary && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                {standardItemsSummary}
                              </div>
                            )}
                            {req.dateRequired && (
                              <div className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300 mt-1">
                                <Calendar className="w-3 h-3" />
                                <span>Required: {req.dateRequired}</span>
                              </div>
                            )}
                          </td>

                          <td className="py-3.5 px-4 align-top text-right font-mono tabular-nums font-bold text-slate-900 dark:text-white whitespace-nowrap">
                            {formatRequisitionMoney(req.totalAmount ?? req.amount, 'UGX')}
                          </td>

                          <td className="py-3.5 px-4 align-top max-w-xs">
                            <span
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap ${getStatusPillClasses(
                                status
                              )}`}
                            >
                              {displayStatus}
                            </span>
                            <div
                              className={`text-[11px] mt-1 leading-snug ${
                                status === 'Approved'
                                  ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                  : status === 'Declined'
                                  ? 'text-rose-600 dark:text-rose-400 font-medium'
                                  : status === 'Canceled'
                                  ? 'text-slate-500 dark:text-slate-400 font-medium'
                                  : 'text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {statusSubNote}
                            </div>
                          </td>

                          <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setExpandedId(isExpanded ? null : req.id)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                                isPending && cardCanApprove
                                  ? 'bg-[#0070F2] hover:bg-[#0057D2] text-white'
                                  : 'border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              <span>
                                {isExpanded
                                  ? 'Hide'
                                  : isPending && cardCanApprove
                                  ? 'Review'
                                  : isPending
                                  ? 'View / Withdraw'
                                  : 'Details'}
                              </span>
                              {isExpanded ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr>
                            <td
                              colSpan={6}
                              className="p-4 bg-[#F8FAFC] dark:bg-[#171C22] border-t border-[#E5E8EC] dark:border-[#2E3742]"
                            >
                              <div className="space-y-4">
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
                                            {formatRequisitionMoney(
                                              req.totalAmount ?? req.amount,
                                              'UGX'
                                            )}
                                          </td>
                                        </tr>
                                      </tfoot>
                                    </table>
                                  </div>
                                </div>

                                <div className="space-y-2.5">
                                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#1D2D3E] dark:text-[#EAECEE]">
                                    Approval Process
                                  </h4>

                                  {status === 'Declined' &&
                                    (req.declineReason || req.approverNote) && (
                                      <div className="p-3 rounded-md bg-[#FFEFEF] dark:bg-rose-950/40 border border-[#F7B9B9] dark:border-rose-800/60 text-xs text-[#AA0808] dark:text-rose-300">
                                        <strong>Decline reason:</strong>{' '}
                                        {req.declineReason || req.approverNote}
                                      </div>
                                    )}

                                  {status === 'Canceled' && req.cancelReason && (
                                    <div className="p-3 rounded-md bg-[#F1F3F5] dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#394553] text-xs text-[#556B82] dark:text-[#A9B7C6]">
                                      <strong>Withdrawal / Cancel note:</strong> {req.cancelReason}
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
                                              Confirm Withdraw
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
                                            <span>Withdraw Request</span>
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  )}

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
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUB-VIEW 2: COMMITMENTS & SPEND REPORT (mirrors Leave's Taken vs. Remaining Report) */}
      {sectionView === 'report' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-[#1D2D3E] dark:text-white">
                Active Commitments &amp; Approved Spend — {reportYear}
              </h3>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                Declined, Withdrawn, and Canceled requisitions are automatically excluded from active pending UGX commitments.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Report Year"
                value={reportYear}
                onChange={(e) => setReportYear(Number(e.target.value))}
                className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg px-3 py-2 text-xs font-bold text-[#1D2D3E] dark:text-white focus:outline-none focus:border-[#0070F2]"
              >
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr} {yr === currentYear ? '(Current Year)' : '(Archive)'}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => exportRequisitionReportToCsv(filteredReportRequisitions, reportYear)}
                disabled={filteredReportRequisitions.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1D2D3E] hover:bg-[#15222E] dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
            </div>
          </div>

          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Pending Approval ({reportYear})
              </p>
              <p className="text-2xl font-bold text-[#C35500] dark:text-[#FFAC4B] tabular-nums mt-1.5">
                {reportCommitments.pendingCommitmentCount}
              </p>
              <p className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] tabular-nums mt-0.5">
                {formatRequisitionMoney(reportCommitments.pendingCommitmentUgx, 'UGX')}
              </p>
            </div>

            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Approved Spend
              </p>
              <p className="text-2xl font-bold text-[#188918] dark:text-[#4CD964] tabular-nums mt-1.5">
                {reportCommitments.counts.Approved}
              </p>
              <p className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] tabular-nums mt-0.5">
                {formatRequisitionMoney(reportCommitments.approvedUgx, 'UGX')}
              </p>
            </div>

            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Declined (Excluded)
              </p>
              <p className="text-2xl font-bold text-[#AA0808] dark:text-rose-400 tabular-nums mt-1.5">
                {reportCommitments.counts.Declined}
              </p>
              <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Not in active commitments
              </p>
            </div>

            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Withdrawn / Canceled
              </p>
              <p className="text-2xl font-bold text-[#556B82] dark:text-[#A9B7C6] tabular-nums mt-1.5">
                {reportCommitments.counts.Canceled}
              </p>
              <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Not in active commitments
              </p>
            </div>
          </div>

          {/* Standard Items Breakdown Card */}
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
            <div className="p-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-4 h-4 text-[#556B82] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={reportSearch}
                  onChange={(e) => setReportSearch(e.target.value)}
                  placeholder="Filter by requester, branch, or activity..."
                  className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-xs text-[#1D2D3E] dark:text-slate-100 focus:outline-none focus:border-[#0070F2]"
                />
              </div>

              <div className="flex items-center gap-2 text-xs">
                <label
                  htmlFor="hr-report-standard-item"
                  className="font-semibold text-[#556B82] dark:text-[#8A9DB2]"
                >
                  Standard item:
                </label>
                <select
                  id="hr-report-standard-item"
                  value={reportStandardItemFilter}
                  onChange={(e) => setReportStandardItemFilter(e.target.value)}
                  className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg px-3 py-1.5 text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 focus:outline-none focus:border-[#0070F2]"
                >
                  <option value="ALL">All Standard Items</option>
                  {activeStandardItems.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {standardItemBreakdown.length === 0 ? (
              <div className="py-12 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No requisition budget rows match the selected filters for {reportYear}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-semibold">Standard Item</th>
                      <th className="py-3 px-4 font-semibold text-right">Budget Lines</th>
                      <th className="py-3 px-4 font-semibold text-right">
                        Pending Commitment (UGX)
                      </th>
                      <th className="py-3 px-4 font-semibold text-right">Approved Spend (UGX)</th>
                      <th className="py-3 px-4 font-semibold text-right">
                        Declined / Withdrawn (UGX)
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {standardItemBreakdown.map((row) => (
                      <tr
                        key={row.label}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-3 px-4 font-bold text-slate-900 dark:text-slate-100">
                          {row.label}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {row.lineCount}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-amber-700 dark:text-amber-400">
                          {formatRequisitionMoney(row.pendingUgx, 'UGX')}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                          {formatRequisitionMoney(row.approvedUgx, 'UGX')}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatRequisitionMoney(row.excludedUgx, 'UGX')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUB-VIEW 3: STANDARD ITEMS & RULES (mirrors Leave Types & Entitlements) */}
      {sectionView === 'policies' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#1D2D3E] dark:text-white">
                MK eRequisition Standard Items &amp; Approval Rules
              </h3>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Budget details rows auto-sum into Total Amount in UGX, require Date required, enforce a non-empty reason on Declined decisions, and exclude Declined, Withdrawn, and Canceled records from active pending commitments.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setIsNewModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New eRequisition</span>
            </button>
          </div>

          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-3 px-4 font-semibold">#</th>
                    <th className="py-3 px-4 font-semibold">Standard Item</th>
                    <th className="py-3 px-4 font-semibold">Currency</th>
                    <th className="py-3 px-4 font-semibold">Validation Rule</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {activeStandardItems.map((item, idx) => (
                    <tr
                      key={item}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3.5 px-4 font-mono text-slate-500 tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-slate-100">
                        {item}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-700 dark:text-slate-300">
                        UGX
                      </td>
                      <td className="py-3.5 px-4 text-slate-600 dark:text-slate-300">
                        Row amount in UGX &gt; 0 · Auto-summed to Total Amount in UGX
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70">
                          Active
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-3 border-t border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 flex flex-wrap items-center gap-3 text-[11px] text-slate-600 dark:text-slate-300">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Fee note Status options:
              </span>
              <span>{FEE_NOTE_STATUS_OPTIONS.join(' · ')}</span>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: NEW MK eREQUISITION (mirrors Log Staff Leave Request modal pattern) */}
      {isNewModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-2.5 sm:p-6 bg-slate-950/60 backdrop-blur-xs overflow-y-auto overscroll-contain"
          onClick={() => setIsNewModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="New MK eRequisition"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[calc(100dvh-1.25rem)] sm:max-h-[90dvh] overflow-y-auto overflow-x-hidden overscroll-contain my-auto relative rounded-xl shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setIsNewModalOpen(false)}
              aria-label="Close eRequisition modal"
              className="absolute right-3.5 top-3.5 z-10 p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
            <MkERequisitionForm
              requesterName={currentUserName}
              requesterRole={currentUserRole}
              requesterId={currentUserId}
              requesterEmail={currentUserEmail}
              branchId={activeBranchId}
              branch={activeBranch}
              directoryUsers={directoryUsers}
              standardItems={standardItems}
              compact={true}
              onSubmit={handleFormSubmit}
              onCancel={() => setIsNewModalOpen(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
