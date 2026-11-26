import React, { useState, useMemo, useEffect } from 'react';
import {
  Banknote,
  CheckCircle2,
  XCircle,
  Clock,
  FileText,
  Building2,
  Bell,
  History,
  Send,
  ShieldCheck,
  AlertCircle,
  MessageSquareQuote,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { showCleanMessage } from '../utils/notification';
import {
  type RequisitionStage,
  type ApprovalActionType,
  type RequisitionDecisionLog,
  type CashRequisitionItem,
  type RequisitionNotification,
  type CreateCashRequisitionInput,
  INITIAL_REQUISITIONS,
  INITIAL_NOTIFICATIONS,
  formatRequisitionMoney,
  loadLocalRequisitions,
  saveLocalRequisitions,
  loadLocalNotifications,
  saveLocalNotifications,
  buildNewCashRequisition,
  applyRequisitionDecision,
  syncCashRequisitionToSupabase,
} from '../lib/cashRequisitionStore';

export type {
  RequisitionStage,
  ApprovalActionType,
  RequisitionDecisionLog,
  CashRequisitionItem,
  RequisitionNotification,
  CreateCashRequisitionInput,
};
export { INITIAL_REQUISITIONS, INITIAL_NOTIFICATIONS };

export interface CashRequisitionModuleProps {
  currentUserName?: string;
  currentUserRole?: string;
  activeBranch?: string;
  isApprover?: boolean;
  searchQuery?: string;
  compactHeader?: boolean;
  /** Controlled shared state (optional — falls back to local state if omitted) */
  requisitions?: CashRequisitionItem[];
  notifications?: RequisitionNotification[];
  onCreateRequisition?: (input: CreateCashRequisitionInput) => CashRequisitionItem;
  onApplyDecision?: (
    req: CashRequisitionItem,
    action: ApprovalActionType,
    reason: string
  ) => { updated: CashRequisitionItem; notification: RequisitionNotification } | null;
  onMarkAllNotificationsRead?: () => void;
  onMarkNotificationRead?: (notificationId: string) => void;
  onPendingCountChange?: (count: number) => void;
}

export default function CashRequisitionModule({
  currentUserName = 'Managing Partner',
  currentUserRole = 'Senior Approver',
  activeBranch = 'Kampala Central (Head Office)',
  isApprover = true,
  searchQuery = '',
  compactHeader = false,
  requisitions: controlledRequisitions,
  notifications: controlledNotifications,
  onCreateRequisition,
  onApplyDecision,
  onMarkAllNotificationsRead,
  onMarkNotificationRead,
  onPendingCountChange,
}: CashRequisitionModuleProps) {
  const { branches, cases } = useApp();

  const [localRequisitions, setLocalRequisitions] = useState<CashRequisitionItem[]>(() =>
    loadLocalRequisitions()
  );
  const [localNotifications, setLocalNotifications] = useState<RequisitionNotification[]>(() =>
    loadLocalNotifications()
  );

  const isControlledReqs = Array.isArray(controlledRequisitions);
  const isControlledNotifs = Array.isArray(controlledNotifications);

  const requisitions = isControlledReqs ? controlledRequisitions : localRequisitions;
  const notifications = isControlledNotifs ? controlledNotifications : localNotifications;

  const [filterStage, setFilterStage] = useState<'All' | RequisitionStage>('All');

  // New request form state
  const [purpose, setPurpose] = useState('');
  const [branch, setBranch] = useState(
    activeBranch && activeBranch !== 'All Firm Branches'
      ? activeBranch
      : 'Kampala Central (Head Office)'
  );
  const [caseRef, setCaseRef] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'UGX' | 'USD'>('UGX');

  // Active review/approval inline panel state
  const [activeDecisionId, setActiveDecisionId] = useState<string | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  const [expandedLogsId, setExpandedLogsId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (activeBranch && activeBranch !== 'All Firm Branches') {
      setBranch(activeBranch);
    }
  }, [activeBranch]);

  useEffect(() => {
    if (!isControlledReqs) {
      saveLocalRequisitions(localRequisitions);
    }
    if (onPendingCountChange) {
      const pending = requisitions.filter(
        (r) => r.stage === 'Pending Review' || r.stage === 'Level 1 Approved'
      ).length;
      onPendingCountChange(pending);
    }
  }, [isControlledReqs, localRequisitions, requisitions, onPendingCountChange]);

  useEffect(() => {
    if (!isControlledNotifs) {
      saveLocalNotifications(localNotifications);
    }
  }, [isControlledNotifs, localNotifications]);

  const branchChoices = useMemo(() => {
    const base =
      Array.isArray(branches) && branches.length > 0
        ? branches.map((b) => b.name)
        : [
            'Kampala Central (Head Office)',
            'Fort Portal Branch',
            'Mbarara Branch',
            'Masaka Branch',
            'Jinja Branch',
            'Masindi Branch',
            'Gulu Branch',
          ];
    if (branch && !base.includes(branch)) {
      return [branch, ...base];
    }
    return base;
  }, [branches, branch]);

  const caseSuggestions = useMemo(() => {
    if (!Array.isArray(cases)) return [];
    const seen = new Set<string>();
    const results: Array<{ fileNumber: string; label: string }> = [];
    for (const c of cases) {
      const ref = String(c.suitNumber || c.firmRefNumber || c.case_number || '').trim();
      if (!ref || seen.has(ref)) continue;
      seen.add(ref);
      results.push({
        fileNumber: ref,
        label: c.title ? `${ref} — ${c.title}` : ref,
      });
      if (results.length >= 60) break;
    }
    return results;
  }, [cases]);

  const unreadCount = useMemo(
    () => notifications.filter((n) => n.unread).length,
    [notifications]
  );

  const stageCounts = useMemo(() => {
    const counts: Record<'All' | RequisitionStage, number> = {
      All: requisitions.length,
      'Pending Review': 0,
      'Level 1 Approved': 0,
      Approved: 0,
      Denied: 0,
    };
    requisitions.forEach((r) => {
      counts[r.stage] = (counts[r.stage] || 0) + 1;
    });
    return counts;
  }, [requisitions]);

  const visibleRequisitions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return requisitions.filter((r) => {
      if (filterStage !== 'All' && r.stage !== filterStage) return false;
      if (!q) return true;
      return (
        r.referenceCode.toLowerCase().includes(q) ||
        r.requesterName.toLowerCase().includes(q) ||
        r.purpose.toLowerCase().includes(q) ||
        r.branch.toLowerCase().includes(q) ||
        (r.caseRef || '').toLowerCase().includes(q) ||
        r.stage.toLowerCase().includes(q)
      );
    });
  }, [requisitions, filterStage, searchQuery]);

  function handleCreateRequest(e: React.FormEvent) {
    e.preventDefault();
    const numericAmount = Number(amount);
    if (!purpose.trim() || !numericAmount || numericAmount <= 0) {
      setFormError('Please enter a valid purpose and amount greater than zero.');
      return;
    }

    const input: CreateCashRequisitionInput = {
      purpose: purpose.trim(),
      amount: numericAmount,
      currency,
      branch: branch.trim() || 'Kampala Central (Head Office)',
      caseRef: caseRef.trim() || undefined,
      requesterName: currentUserName,
      requesterRole: currentUserRole,
    };

    if (onCreateRequisition) {
      onCreateRequisition(input);
    } else {
      const newReq = buildNewCashRequisition(requisitions, input);
      setLocalRequisitions((prev) => [newReq, ...prev]);
      void syncCashRequisitionToSupabase(newReq);
      showCleanMessage(
        `Cash requisition ${newReq.referenceCode} submitted for Level 1 review.`,
        'success'
      );
    }

    setPurpose('');
    setCaseRef('');
    setAmount('');
    setFormError(null);
  }

  function handleApplyDecision(req: CashRequisitionItem, action: ApprovalActionType) {
    const cleanReason = decisionReason.trim();
    if (!cleanReason) {
      setFormError(`Please enter a reason before marking ${req.referenceCode} as ${action}.`);
      return;
    }

    if (onApplyDecision) {
      const result = onApplyDecision(req, action, cleanReason);
      if (!result) return;
    } else {
      const { updated, notification } = applyRequisitionDecision(
        req,
        action,
        currentUserName,
        currentUserRole,
        cleanReason
      );

      setLocalRequisitions((prev) =>
        prev.map((item) => (item.id === req.id ? updated : item))
      );
      setLocalNotifications((prev) => [notification, ...prev]);
      void syncCashRequisitionToSupabase(updated);

      showCleanMessage(
        `${req.referenceCode} marked as ${action} by ${currentUserName}: "${cleanReason}"`,
        action === 'Denied' ? 'warning' : 'success'
      );
    }

    setActiveDecisionId(null);
    setDecisionReason('');
    setExpandedLogsId(req.id);
    setFormError(null);
  }

  function markAllNotificationsRead() {
    if (onMarkAllNotificationsRead) {
      onMarkAllNotificationsRead();
    } else {
      setLocalNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));
    }
  }

  function markSingleNotificationRead(id: string) {
    if (onMarkNotificationRead) {
      onMarkNotificationRead(id);
    } else {
      setLocalNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, unread: false } : n))
      );
    }
  }

  function getStageBadgeClass(stage: RequisitionStage) {
    switch (stage) {
      case 'Approved':
        return 'bg-[#EBF8EE] dark:bg-[#188918]/20 text-[#188918] dark:text-[#4CD964] border-[#B7E4C0] dark:border-[#188918]/40';
      case 'Level 1 Approved':
        return 'bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0070F2] dark:text-[#4DB1FF] border-[#B3D7FF] dark:border-[#0070F2]/40';
      case 'Denied':
        return 'bg-[#FFEFEF] dark:bg-[#AA0808]/20 text-[#AA0808] dark:text-[#FF7A7A] border-[#F7B9B9] dark:border-[#AA0808]/40';
      default:
        return 'bg-[#FFF4E5] dark:bg-[#C35500]/20 text-[#C35500] dark:text-[#FFAC4B] border-[#FFD6A5] dark:border-[#C35500]/40';
    }
  }

  return (
    <div className="space-y-5 max-w-7xl mx-auto">
      {/* Top Header & Decision Notifications Feed */}
      <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-[#EBF5FF] dark:bg-[#0070F2]/20 border border-[#B3D7FF] dark:border-[#0070F2]/35 text-[#0070F2] dark:text-[#4DB1FF] flex items-center justify-center shrink-0">
              <Banknote className="w-5 h-5" />
            </div>
            <div>
              {compactHeader ? (
                <h2 className="text-base sm:text-lg font-bold text-[#1D2D3E] dark:text-[#EAECEE] tracking-tight">
                  Cash Requisitions — Multi-Level Review &amp; Approval
                </h2>
              ) : (
                <h1 className="text-lg sm:text-xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] tracking-tight">
                  Cash Requisition &amp; Multi-Level Approval Workflow
                </h1>
              )}
              <p className="text-xs sm:text-[13px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Submit requisitions, complete Level 1 &amp; Level 2 reviews, and log mandatory reasons on every decision.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-[4px] bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0070F2] dark:text-[#4DB1FF] border border-[#B3D7FF] dark:border-[#0070F2]/35 tabular-nums">
              <Bell className="w-3.5 h-3.5" />
              {unreadCount} Unread Notice{unreadCount === 1 ? '' : 's'}
            </span>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={markAllNotificationsRead}
                className="text-xs font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer whitespace-nowrap"
              >
                Mark all read
              </button>
            )}
          </div>
        </div>

        {/* Decision Notifications Banner List */}
        {notifications.length > 0 && (
          <div className="space-y-2 pt-3 border-t border-[#E5E8EC] dark:border-[#2E3742]">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
              <span>Decision Notifications (Reviewed, Approved &amp; Denied)</span>
              <span className="tabular-nums normal-case font-medium">
                Showing latest {Math.min(4, notifications.length)} of {notifications.length}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {notifications.slice(0, 4).map((n) => (
                <div
                  key={n.id}
                  onClick={() => n.unread && markSingleNotificationRead(n.id)}
                  className={`p-3 rounded-md border text-xs space-y-1 transition ${
                    n.unread ? 'cursor-pointer ring-1 ring-[#0070F2]/40' : 'opacity-85'
                  } ${
                    n.status === 'Denied'
                      ? 'bg-[#FFEFEF] dark:bg-[#AA0808]/20 border-[#F7B9B9] dark:border-[#AA0808]/40 text-[#AA0808] dark:text-[#FF7A7A]'
                      : n.status === 'Approved'
                      ? 'bg-[#EBF8EE] dark:bg-[#188918]/20 border-[#B7E4C0] dark:border-[#188918]/40 text-[#188918] dark:text-[#4CD964]'
                      : 'bg-[#FFF4E5] dark:bg-[#C35500]/20 border-[#FFD6A5] dark:border-[#C35500]/40 text-[#C35500] dark:text-[#FFAC4B]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 font-bold">
                    <span className="inline-flex items-center gap-1.5 font-mono">
                      {n.unread && (
                        <span
                          className="w-2 h-2 rounded-full bg-[#0070F2] dark:bg-[#4DB1FF] shrink-0"
                          title="Unread decision notice"
                        />
                      )}
                      {n.referenceCode} · {n.status}
                    </span>
                    <span className="text-[11px] font-normal text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                      {n.createdAt}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#1D2D3E] dark:text-[#D5DCE3]">
                    For <strong>{n.recipientName}</strong> by <strong>{n.actorName}</strong>
                  </div>
                  <div className="text-xs font-medium pt-0.5">Reason: &ldquo;{n.reason}&rdquo;</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {formError && (
        <div
          role="alert"
          className="px-4 py-3 text-xs font-semibold text-[#AA0808] dark:text-[#FF7A7A] bg-[#FFEFEF] dark:bg-[#AA0808]/20 border border-[#F7B9B9] dark:border-[#AA0808]/40 rounded-lg flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{formError}</span>
        </div>
      )}

      {/* Main Grid: New Requisition Form + Queue & Multi-Level Approvals */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
        {/* New Cash Requisition Form */}
        <form
          onSubmit={handleCreateRequest}
          className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)] space-y-4 h-fit"
        >
          <div className="pb-3 border-b border-[#E5E8EC] dark:border-[#2E3742]">
            <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
              New Cash Requisition Request
            </h2>
            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
              Requests start at Level 1 Review and progress to Level 2 Final Approval.
            </p>
          </div>

          <div>
            <label
              htmlFor="req-purpose"
              className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#D5DCE3] mb-1.5"
            >
              Purpose / Expense Details *
            </label>
            <textarea
              id="req-purpose"
              rows={3}
              required
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="e.g., Court filing fees, witness travel, registry stamps..."
              className="w-full px-3 py-2 text-xs bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] rounded-md text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="req-amount"
                className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#D5DCE3] mb-1.5"
              >
                Amount *
              </label>
              <input
                id="req-amount"
                type="number"
                min="1"
                step="any"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="250000"
                className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] rounded-md text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
              />
            </div>

            <div>
              <label
                htmlFor="req-currency"
                className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#D5DCE3] mb-1.5"
              >
                Currency
              </label>
              <select
                id="req-currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value as 'UGX' | 'USD')}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] rounded-md text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
              >
                <option value="UGX">UGX</option>
                <option value="USD">USD</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="req-branch"
              className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#D5DCE3] mb-1.5"
            >
              Branch
            </label>
            <select
              id="req-branch"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] rounded-md text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
            >
              {branchChoices.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="req-case-ref"
              className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#D5DCE3] mb-1.5"
            >
              Case File Reference (Optional)
            </label>
            <input
              id="req-case-ref"
              type="text"
              list="mk-cash-req-case-suggestions"
              value={caseRef}
              onChange={(e) => setCaseRef(e.target.value)}
              placeholder="e.g., HC-2026-CV-019"
              className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] rounded-md text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
            />
            {caseSuggestions.length > 0 && (
              <datalist id="mk-cash-req-case-suggestions">
                {caseSuggestions.map((c) => (
                  <option key={c.fileNumber} value={c.fileNumber}>
                    {c.label}
                  </option>
                ))}
              </datalist>
            )}
          </div>

          <button
            type="submit"
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-[#0070F2] hover:bg-[#0057D2] active:bg-[#0040B0] text-white text-xs font-semibold transition cursor-pointer shadow-xs"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Submit Cash Requisition</span>
          </button>
        </form>

        {/* Requisition Queue & Multi-Level Approval Workspace */}
        <section className="lg:col-span-2 space-y-4">
          {/* SAP Horizon Segmented Filter Bar */}
          <div className="inline-flex items-center gap-1 p-0.5 bg-[#EBEEF2] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md overflow-x-auto max-w-full">
            {(['All', 'Pending Review', 'Level 1 Approved', 'Approved', 'Denied'] as const).map(
              (stage) => (
                <button
                  key={stage}
                  type="button"
                  onClick={() => setFilterStage(stage)}
                  className={`px-3 py-1.5 rounded-[4px] text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                    filterStage === stage
                      ? 'bg-[#0070F2] text-white shadow-xs'
                      : 'text-[#556B82] dark:text-[#A9B7C6] hover:text-[#1D2D3E] dark:hover:text-white'
                  }`}
                >
                  {stage} ({stageCounts[stage]})
                </button>
              )
            )}
          </div>

          {visibleRequisitions.length === 0 ? (
            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-10 text-center space-y-2">
              <Banknote className="w-8 h-8 text-[#8A9DB2] mx-auto" />
              <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                No cash requisitions match this stage or search filter.
              </p>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                Switch the filter above or submit a new cash requisition request on the left.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleRequisitions.map((req) => {
                const isFinalized = req.stage === 'Approved' || req.stage === 'Denied';
                const isDeciding = activeDecisionId === req.id;
                const isLogsOpen = expandedLogsId === req.id;
                const latestLog = req.logs.length > 0 ? req.logs[req.logs.length - 1] : null;

                return (
                  <article
                    key={req.id}
                    className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)] space-y-4"
                  >
                    {/* Header Row */}
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono font-bold text-[#0070F2] dark:text-[#4DB1FF]">
                            {req.referenceCode}
                          </span>
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-[4px] text-[11px] font-semibold border ${getStageBadgeClass(
                              req.stage
                            )}`}
                          >
                            {req.stage}
                          </span>
                          {!isFinalized && (
                            <span className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2]">
                              Level {req.currentLevel} of 2
                            </span>
                          )}
                        </div>

                        <h3 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">
                          {req.purpose}
                        </h3>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#556B82] dark:text-[#8A9DB2]">
                          <span className="font-semibold text-[#1D2D3E] dark:text-[#D5DCE3]">
                            {req.requesterName}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{req.requesterRole}</span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            <Building2 className="w-3.5 h-3.5 text-[#556B82]" />
                            {req.branch}
                          </span>
                          {req.caseRef && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 font-mono text-[#1D2D3E] dark:text-[#D5DCE3]">
                                <FileText className="w-3.5 h-3.5 text-[#556B82]" />
                                {req.caseRef}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="sm:text-right shrink-0 space-y-1">
                        <p className="text-base sm:text-lg font-bold text-[#1D2D3E] dark:text-[#EAECEE] font-mono tabular-nums">
                          {formatRequisitionMoney(req.amount, req.currency)}
                        </p>
                        <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">{req.createdAt}</p>
                      </div>
                    </div>

                    {/* Latest Decision Note Preview */}
                    {latestLog && (
                      <div className="px-3 py-2 rounded-md bg-[#F5F6F7] dark:bg-[#171C22] border border-[#E5E8EC] dark:border-[#2E3742] flex items-start gap-2 text-xs">
                        <MessageSquareQuote className="w-3.5 h-3.5 text-[#556B82] shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                            {latestLog.levelLabel} ({latestLog.action})
                          </span>
                          <span className="text-[#556B82] dark:text-[#8A9DB2]">
                            {' '}
                            by {latestLog.actorName}:{' '}
                          </span>
                          <span className="text-[#1D2D3E] dark:text-[#D5DCE3]">
                            &ldquo;{latestLog.reason}&rdquo;
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Multi-Level Progress Bar / Stepper */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#E5E8EC] dark:border-[#2E3742] text-xs">
                      <div className="flex flex-wrap items-center gap-3 text-[11px]">
                        <span
                          className={`inline-flex items-center gap-1 font-semibold ${
                            req.stage === 'Level 1 Approved' || req.stage === 'Approved'
                              ? 'text-[#188918] dark:text-[#4CD964]'
                              : req.stage === 'Denied'
                              ? 'text-[#AA0808] dark:text-[#FF7A7A]'
                              : 'text-[#C35500] dark:text-[#FFAC4B]'
                          }`}
                        >
                          <Clock className="w-3.5 h-3.5" />
                          Level 1: {req.stage === 'Pending Review' ? 'Awaiting Review' : 'Cleared'}
                        </span>
                        <span aria-hidden="true" className="text-[#8A9DB2]">
                          →
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 font-semibold ${
                            req.stage === 'Approved'
                              ? 'text-[#188918] dark:text-[#4CD964]'
                              : req.stage === 'Denied'
                              ? 'text-[#AA0808] dark:text-[#FF7A7A]'
                              : req.stage === 'Level 1 Approved'
                              ? 'text-[#0070F2] dark:text-[#4DB1FF]'
                              : 'text-[#556B82] dark:text-[#8A9DB2]'
                          }`}
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Level 2:{' '}
                          {req.stage === 'Approved'
                            ? 'Final Approved'
                            : req.stage === 'Denied'
                            ? 'Denied'
                            : req.stage === 'Level 1 Approved'
                            ? 'Ready for Final Sign-Off'
                            : 'Waiting on Level 1'}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setExpandedLogsId(isLogsOpen ? null : req.id)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold text-[#556B82] dark:text-[#A9B7C6] hover:bg-[#F5F6F7] dark:hover:bg-[#232A33] hover:text-[#1D2D3E] dark:hover:text-white transition cursor-pointer"
                        >
                          <History className="w-3.5 h-3.5" />
                          <span>Audit Trail ({req.logs.length})</span>
                        </button>

                        {isApprover && !isFinalized && (
                          <button
                            type="button"
                            onClick={() => {
                              if (isDeciding) {
                                setActiveDecisionId(null);
                                setDecisionReason('');
                              } else {
                                setActiveDecisionId(req.id);
                                setDecisionReason('');
                                setFormError(null);
                              }
                            }}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                              isDeciding
                                ? 'bg-[#EBEEF2] dark:bg-[#2E3742] text-[#1D2D3E] dark:text-white'
                                : 'bg-[#0070F2] hover:bg-[#0057D2] text-white'
                            }`}
                          >
                            {isDeciding
                              ? 'Cancel'
                              : req.currentLevel === 1
                              ? 'Level 1 Review'
                              : 'Level 2 Sign-Off'}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Inline Review / Approval Panel with Mandatory Reason */}
                    {isDeciding && isApprover && !isFinalized && (
                      <div className="p-4 rounded-md bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label
                            htmlFor={`decision-reason-${req.id}`}
                            className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE]"
                          >
                            {req.currentLevel === 1
                              ? 'Level 1 Review / Approval Decision'
                              : 'Level 2 Final Finance Approval Decision'}{' '}
                            — Mandatory Reason *
                          </label>
                          <span className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                            Acting as {currentUserName}
                          </span>
                        </div>

                        <textarea
                          id={`decision-reason-${req.id}`}
                          rows={2}
                          value={decisionReason}
                          onChange={(e) => setDecisionReason(e.target.value)}
                          placeholder="Enter verification notes, budget check, or denial justification (sent in decision notification)..."
                          className="w-full px-3 py-2 text-xs bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#374350] rounded-md text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
                        />

                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => handleApplyDecision(req, 'Reviewed')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#FFF4E5] dark:bg-[#C35500]/20 hover:bg-[#FFE8C8] text-[#C35500] dark:text-[#FFAC4B] border border-[#FFD6A5] dark:border-[#C35500]/40 text-xs font-semibold cursor-pointer"
                          >
                            <Clock className="w-3.5 h-3.5" />
                            <span>Log Reviewed</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleApplyDecision(req, 'Denied')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white dark:bg-[#1D232A] hover:bg-[#FFEFEF] dark:hover:bg-[#AA0808]/20 text-[#AA0808] dark:text-[#FF7A7A] border border-[#F7B9B9] dark:border-[#AA0808]/40 text-xs font-semibold cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Deny</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleApplyDecision(req, 'Approved')}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#188918] hover:bg-[#136E13] text-white text-xs font-semibold cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>
                              {req.currentLevel === 1
                                ? 'Approve Level 1'
                                : 'Final Approve (Level 2)'}
                            </span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Decision Audit Log */}
                    {isLogsOpen && (
                      <div className="pt-3 border-t border-[#E5E8EC] dark:border-[#2E3742] space-y-2">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                          Decision Audit Trail
                        </p>
                        <div className="space-y-2">
                          {req.logs.map((log) => (
                            <div
                              key={log.id}
                              className="p-3 rounded-md bg-[#F5F6F7] dark:bg-[#171C22] border border-[#E5E8EC] dark:border-[#2E3742] text-xs space-y-1"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                                  {log.levelLabel} ·{' '}
                                  <span
                                    className={
                                      log.action === 'Denied'
                                        ? 'text-[#AA0808] dark:text-[#FF7A7A]'
                                        : log.action === 'Approved'
                                        ? 'text-[#188918] dark:text-[#4CD964]'
                                        : 'text-[#C35500] dark:text-[#FFAC4B]'
                                    }
                                  >
                                    {log.action}
                                  </span>
                                </span>
                                <span className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                                  {log.timestamp}
                                </span>
                              </div>
                              <p className="text-[#1D2D3E] dark:text-[#D5DCE3]">{log.reason}</p>
                              <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                                {log.actorName} ({log.actorRole})
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
