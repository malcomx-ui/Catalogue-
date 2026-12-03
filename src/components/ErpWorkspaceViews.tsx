import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useApp } from '../context/AppContext';
import { getEffectiveUser, isUserAdmin } from '../lib/supabase';
import { pb } from '../lib/pocketbase';
import { resolveRoleDisplayTitle } from '../types';
import {
  fetchLoginSessions,
  recordCurrentUserSession,
  revokeUserSession,
  type UserLoginSession,
} from '../services/sessionService';
import CashRequisitionModule from './CashRequisitionModule';
import { HrModuleEntry } from './HrModuleBundle';
import type { ActiveUser } from '../lib/hrSupabase';
import {
  canApproveCashRequisitions,
  isAdminFinanceAssistantUser,
  isSuperAdminUser,
} from '../lib/hrSupabase';
import { canAccessApprovalsModule } from '../utils/permissions';
import {
  countPendingLeaveApprovalsForActor,
  loadAllLeaveRequestsMerged,
  LEAVE_STATUS_CHANGED_EVENT,
  LEAVE_WORKFLOW_UPDATED_EVENT,
} from '../lib/leaveWorkflow';
import {
  canUserApproveRequisition,
  hasFinanceAdminRequisitionAccess,
  isActivePendingCommitment,
  isUserInRequisitionApprovalProcess,
  type ApproverDirectoryCandidate,
  type ApprovalActionType,
  type CashRequisitionItem,
  type CreateCashRequisitionInput,
  type RequisitionNotification,
} from '../lib/cashRequisitionStore';
import {
  ClipboardCheck,
  CheckCircle2,
  XCircle,
  Clock,
  MessageSquare,
  Send,
  ShieldCheck,
  Sliders,
  Network,
  Users,
  Lock,
  Banknote,
  Monitor,
  Smartphone,
  Tablet,
  Globe,
  RefreshCw,
  Download,
  Search,
  Ban,
  Activity,
  Loader2,
  KeyRound,
  AlertCircle,
  CalendarClock,
} from 'lucide-react';

export interface ApprovalWorkflowItem {
  id: string;
  code: string;
  title: string;
  category: 'Fee Note' | 'Vault Release' | 'Filing Clearance' | 'Cash Requisition';
  requester: string;
  branch: string;
  submittedAt: string;
  amountOrDetail: string;
  status: 'Pending' | 'Approved' | 'Rejected';
}

export const INITIAL_APPROVAL_ITEMS: ApprovalWorkflowItem[] = [];

interface ChatMessage {
  id: string;
  channel: string;
  sender: string;
  role: string;
  body: string;
  timestamp: string;
  unread?: boolean;
}

const INITIAL_MESSAGES: ChatMessage[] = [];

export const ApprovalsQueueView: React.FC<{
  approvals: ApprovalWorkflowItem[];
  onDecide: (id: string, decision: 'Approved' | 'Rejected') => void;
  cashRequisitions?: CashRequisitionItem[];
  cashNotifications?: RequisitionNotification[];
  onCreateCashRequisition?: (
    input: CreateCashRequisitionInput
  ) => Promise<CashRequisitionItem | null> | CashRequisitionItem | null;
  onDecideCashRequisition?: (
    req: CashRequisitionItem,
    action: ApprovalActionType,
    reason: string
  ) =>
    | Promise<{ updated: CashRequisitionItem; notification: RequisitionNotification } | null>
    | { updated: CashRequisitionItem; notification: RequisitionNotification }
    | null;
  onMarkAllCashNotificationsRead?: () => void;
  onMarkCashNotificationRead?: (id: string) => void;
  onRefreshRequisitions?: () => Promise<void> | void;
  currentUserName?: string;
  currentUserRole?: string;
  currentUserId?: string;
  currentUserEmployeeId?: string;
  currentUserEmail?: string;
  activeBranchId?: string;
  activeBranch?: string;
  directoryUsers?: ApproverDirectoryCandidate[];
  isApprover?: boolean;
  currentUser?: ActiveUser | null;
  searchQuery?: string;
}> = ({
  approvals,
  onDecide,
  cashRequisitions = [],
  cashNotifications = [],
  onCreateCashRequisition,
  onDecideCashRequisition,
  onMarkAllCashNotificationsRead,
  onMarkCashNotificationRead,
  onRefreshRequisitions,
  currentUserName = 'Managing Partner',
  currentUserRole = 'Senior Approver',
  currentUserId,
  currentUserEmployeeId,
  currentUserEmail,
  activeBranchId,
  activeBranch = 'Kampala Central (Head Office)',
  directoryUsers,
  isApprover = false,
  currentUser,
  searchQuery = '',
}) => {
  const { currentUser: appContextUser, availableUsers } = useApp();
  const resolvedCurrentUser = currentUser || getEffectiveUser(appContextUser);
  const resolvedDirectoryUsers =
    Array.isArray(directoryUsers) && directoryUsers.length > 0 ? directoryUsers : availableUsers;
  const [workspaceSection, setWorkspaceSection] = useState<'cash' | 'leaves' | 'general'>('cash');
  const [livePendingLeaveCount, setLivePendingLeaveCount] = useState<number>(0);
  const [filter, setFilter] = useState<'ALL' | 'Pending' | 'Approved' | 'Rejected'>('ALL');

  const approverActor = useMemo(
    () =>
      resolvedCurrentUser
        ? {
            id: resolvedCurrentUser.id || null,
            userId: resolvedCurrentUser.id || null,
            employeeId:
              (resolvedCurrentUser as any)?.employeeId ||
              (resolvedCurrentUser as any)?.employee_id ||
              null,
            email: resolvedCurrentUser.email || null,
            name: resolvedCurrentUser.name || null,
            isLevel1Approver: Boolean(
              (resolvedCurrentUser as any)?.isLevel1Approver ??
                (resolvedCurrentUser as any)?.is_level1_approver
            ),
            isLevel2Approver: Boolean(
              (resolvedCurrentUser as any)?.isLevel2Approver ??
                (resolvedCurrentUser as any)?.is_level2_approver
            ),
            isFinalApprover: Boolean(
              (resolvedCurrentUser as any)?.isFinalApprover ??
                (resolvedCurrentUser as any)?.is_final_approver
            ),
            isBranchAdmin: Boolean(
              (resolvedCurrentUser as any)?.isBranchAdmin ??
                (resolvedCurrentUser as any)?.is_branch_admin
            ),
            isSuperAdmin: isSuperAdminUser(resolvedCurrentUser),
            isAdminFinanceAssistant: isAdminFinanceAssistantUser(resolvedCurrentUser),
            branchId: (resolvedCurrentUser as any)?.branchId || null,
            branchName: (resolvedCurrentUser as any)?.branchName || null,
          }
        : null,
    [resolvedCurrentUser]
  );
  const canViewApprovals = useMemo(
    () => canAccessApprovalsModule(resolvedCurrentUser),
    [resolvedCurrentUser]
  );

  useEffect(() => {
    let active = true;
    const syncPendingLeaves = async (force: boolean = false) => {
      try {
        const mergedLeaves = await loadAllLeaveRequestsMerged(force);
        if (!active || !Array.isArray(mergedLeaves)) return;
        const count = countPendingLeaveApprovalsForActor(
          mergedLeaves,
          approverActor,
          canViewApprovals
        );
        setLivePendingLeaveCount(count);
      } catch {
        // ignore initial badge fetch error
      }
    };
    void syncPendingLeaves(false);
    const handleLeaveUpdate = () => {
      void syncPendingLeaves(true);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, handleLeaveUpdate);
      window.addEventListener(LEAVE_STATUS_CHANGED_EVENT, handleLeaveUpdate);
      return () => {
        active = false;
        window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, handleLeaveUpdate);
        window.removeEventListener(LEAVE_STATUS_CHANGED_EVENT, handleLeaveUpdate);
      };
    }
    return () => {
      active = false;
    };
  }, [approverActor, canViewApprovals]);

  const visible = useMemo(
    () => (filter === 'ALL' ? approvals : approvals.filter((a) => a.status === filter)),
    [approvals, filter]
  );

  const pbAuthRecord = (pb?.authStore?.record as Record<string, any> | null) || null;
  const hasFinanceAdminRequisitionRole = useMemo(
    () =>
      hasFinanceAdminRequisitionAccess(
        {
          id: currentUserId || approverActor?.id || pbAuthRecord?.id || null,
          userId:
            (resolvedCurrentUser as any)?.userId ||
            currentUserId ||
            approverActor?.userId ||
            pbAuthRecord?.id ||
            null,
          employeeId:
            currentUserEmployeeId ||
            approverActor?.employeeId ||
            (resolvedCurrentUser as any)?.employeeId ||
            (resolvedCurrentUser as any)?.employee_id ||
            pbAuthRecord?.employee_id ||
            null,
          email: currentUserEmail || approverActor?.email || pbAuthRecord?.email || null,
          name:
            currentUserName ||
            approverActor?.name ||
            pbAuthRecord?.name ||
            pbAuthRecord?.full_name ||
            null,
          role: (resolvedCurrentUser as any)?.role || pbAuthRecord?.role || currentUserRole || null,
          roleId:
            (resolvedCurrentUser as any)?.roleId ||
            (resolvedCurrentUser as any)?.role_id ||
            pbAuthRecord?.role_id ||
            null,
          roleTitle:
            (resolvedCurrentUser as any)?.roleTitle ||
            (resolvedCurrentUser as any)?.role_title ||
            pbAuthRecord?.role_title ||
            currentUserRole ||
            (resolvedCurrentUser as any)?.title ||
            pbAuthRecord?.title ||
            null,
          jobTitle:
            (resolvedCurrentUser as any)?.jobTitle ||
            (resolvedCurrentUser as any)?.job_title ||
            pbAuthRecord?.job_title ||
            null,
        },
        resolvedDirectoryUsers
      ),
    [
      currentUserId,
      currentUserEmployeeId,
      currentUserEmail,
      currentUserName,
      currentUserRole,
      approverActor,
      resolvedCurrentUser,
      pbAuthRecord,
      resolvedDirectoryUsers,
    ]
  );
  const hasBroadRequisitionVisibility = Boolean(
    isApprover ||
      canViewApprovals ||
      approverActor?.isSuperAdmin ||
      canApproveCashRequisitions(resolvedCurrentUser) ||
      hasFinanceAdminRequisitionRole
  );
  const cashApprovalActor = useMemo(
    () => ({
      id: currentUserId || approverActor?.id || pbAuthRecord?.id || null,
      userId:
        (resolvedCurrentUser as any)?.userId ||
        currentUserId ||
        approverActor?.userId ||
        pbAuthRecord?.id ||
        null,
      employeeId:
        currentUserEmployeeId ||
        approverActor?.employeeId ||
        (resolvedCurrentUser as any)?.employeeId ||
        (resolvedCurrentUser as any)?.employee_id ||
        pbAuthRecord?.employee_id ||
        null,
      email: currentUserEmail || approverActor?.email || pbAuthRecord?.email || null,
      name:
        currentUserName ||
        approverActor?.name ||
        pbAuthRecord?.name ||
        pbAuthRecord?.full_name ||
        null,
      role: (resolvedCurrentUser as any)?.role || pbAuthRecord?.role || currentUserRole || null,
      roleId:
        (resolvedCurrentUser as any)?.roleId ||
        (resolvedCurrentUser as any)?.role_id ||
        pbAuthRecord?.role_id ||
        null,
      roleTitle:
        (resolvedCurrentUser as any)?.roleTitle ||
        (resolvedCurrentUser as any)?.role_title ||
        currentUserRole ||
        resolveRoleDisplayTitle(
          (resolvedCurrentUser as any)?.role,
          (resolvedCurrentUser as any)?.roleTitle,
          (resolvedCurrentUser as any)?.roleId
        ) ||
        (resolvedCurrentUser as any)?.title ||
        null,
      isApproverRole: hasBroadRequisitionVisibility,
      directoryUsers: resolvedDirectoryUsers,
    }),
    [
      currentUserId,
      currentUserEmployeeId,
      currentUserEmail,
      currentUserName,
      currentUserRole,
      approverActor,
      resolvedCurrentUser,
      pbAuthRecord,
      hasBroadRequisitionVisibility,
      resolvedDirectoryUsers,
    ]
  );
  const visibleCashRequisitions = useMemo(() => {
    if (hasBroadRequisitionVisibility) return cashRequisitions;
    return cashRequisitions.filter(
      (r) =>
        isUserInRequisitionApprovalProcess(r, cashApprovalActor) ||
        canUserApproveRequisition(r, cashApprovalActor)
    );
  }, [hasBroadRequisitionVisibility, cashRequisitions, cashApprovalActor]);

  const generalPendingCount = approvals.filter((a) => a.status === 'Pending').length;
  const activeCashCount = visibleCashRequisitions.filter((r) => isActivePendingCommitment(r)).length;

  return (
    <div className="space-y-5 max-w-7xl mx-auto">
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 pb-4 border-b border-[#E5E8EC] dark:border-[#2E3742]">
        <div>
          <h1 className="text-xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] tracking-tight flex items-center gap-2">
            <ClipboardCheck className="w-5 h-5 text-[#0070F2] dark:text-[#4DB1FF]" />
            Approval Workflows
          </h1>
          <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-1">
            Review and authorize cash requisitions, leave requests, and chambers sign-offs.
          </p>
        </div>

        {/* SAP Horizon Segmented Switcher */}
        <div className="inline-flex items-center p-0.5 bg-[#EBEEF2] dark:bg-[#171C22] rounded-md self-start lg:self-auto overflow-x-auto max-w-full border border-[#D9DFE6] dark:border-[#2E3742]">
          <button
            type="button"
            onClick={() => setWorkspaceSection('cash')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-[4px] transition cursor-pointer whitespace-nowrap tabular-nums ${
              workspaceSection === 'cash'
                ? 'bg-[#0070F2] text-white shadow-xs'
                : 'text-[#556B82] dark:text-[#A9B7C6] hover:text-[#1D2D3E] dark:hover:text-white'
            }`}
          >
            <Banknote className={`w-3.5 h-3.5 ${workspaceSection === 'cash' ? 'text-white' : 'text-[#0070F2] dark:text-[#4DB1FF]'}`} />
            Cash Requisitions ({activeCashCount})
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceSection('leaves')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-[4px] transition cursor-pointer whitespace-nowrap tabular-nums ${
              workspaceSection === 'leaves'
                ? 'bg-[#0070F2] text-white shadow-xs'
                : 'text-[#556B82] dark:text-[#A9B7C6] hover:text-[#1D2D3E] dark:hover:text-white'
            }`}
          >
            <CalendarClock className={`w-3.5 h-3.5 ${workspaceSection === 'leaves' ? 'text-white' : 'text-[#0070F2] dark:text-[#4DB1FF]'}`} />
            Leave Requests ({livePendingLeaveCount})
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceSection('general')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-[4px] transition cursor-pointer whitespace-nowrap tabular-nums ${
              workspaceSection === 'general'
                ? 'bg-[#0070F2] text-white shadow-xs'
                : 'text-[#556B82] dark:text-[#A9B7C6] hover:text-[#1D2D3E] dark:hover:text-white'
            }`}
          >
            Vault, Fees &amp; Filings ({generalPendingCount})
          </button>
        </div>
      </div>

      {/* Cash Requisition Multi-Level Approval Workflow Section */}
      {workspaceSection === 'cash' && (
        <section className="space-y-3">
          <CashRequisitionModule
            compactHeader={true}
            currentUserName={cashApprovalActor.name || currentUserName}
            currentUserRole={cashApprovalActor.roleTitle || currentUserRole}
            currentUserRawRole={cashApprovalActor.role || undefined}
            currentUserRoleId={cashApprovalActor.roleId || undefined}
            currentUserId={cashApprovalActor.userId || cashApprovalActor.id || currentUserId}
            currentUserEmployeeId={cashApprovalActor.employeeId || undefined}
            currentUserEmail={cashApprovalActor.email || currentUserEmail}
            activeBranchId={activeBranchId}
            activeBranch={activeBranch}
            directoryUsers={resolvedDirectoryUsers}
            isApprover={Boolean(
              isApprover ||
                canApproveCashRequisitions(resolvedCurrentUser) ||
                hasFinanceAdminRequisitionRole
            )}
            searchQuery={searchQuery}
            requisitions={visibleCashRequisitions}
            notifications={cashNotifications}
            onRefreshRequisitions={onRefreshRequisitions}
            onCreateRequisition={onCreateCashRequisition}
            onApplyDecision={onDecideCashRequisition}
            onMarkAllNotificationsRead={onMarkAllCashNotificationsRead}
            onMarkNotificationRead={onMarkCashNotificationRead}
          />
        </section>
      )}

      {/* Leave Requests Approval Workflow Section */}
      {workspaceSection === 'leaves' && (
        <section className="space-y-3">
          <HrModuleEntry
            currentUser={resolvedCurrentUser}
            gateForSuperAdmin={false}
            leaveRequestsOnly={true}
            onPendingLeaveCountChange={setLivePendingLeaveCount}
          />
        </section>
      )}

      {/* General Firm Approvals Section (Vault Release, Fee Notes, Filing Clearances) */}
      {workspaceSection === 'general' && (
        <section className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] flex items-center gap-2">
                <ClipboardCheck className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF]" />
                <span>Vault Releases, Fee Notes &amp; Filing Clearances</span>
              </h2>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Chambers operational sign-offs awaiting managing partner authorization.
              </p>
            </div>

            <div className="inline-flex items-center p-0.5 bg-[#EBEEF2] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md self-start">
              {(['ALL', 'Pending', 'Approved', 'Rejected'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilter(tab)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-[4px] transition cursor-pointer whitespace-nowrap ${
                    filter === tab
                      ? 'bg-[#0070F2] text-white shadow-xs'
                      : 'text-[#556B82] dark:text-[#A9B7C6] hover:text-[#1D2D3E] dark:hover:text-white'
                  }`}
                >
                  {tab === 'Pending' ? `Pending (${generalPendingCount})` : tab === 'Rejected' ? 'Declined' : tab}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2.5">
            {visible.length === 0 ? (
              <div className="bg-white dark:bg-[#1D232A] border border-dashed border-[#D9DFE6] dark:border-[#2E3742] rounded-xl py-10 px-6 text-center shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
                <p className="text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                  No general approval items in this queue.
                </p>
                <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-1">
                  Vault release requests, fee notes, and filing clearances will appear here once submitted.
                </p>
              </div>
            ) : (
            visible.map((item) => (
              <div
                key={item.id}
                className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 shadow-[0_1px_2px_rgba(29,45,62,0.04)]"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#556B82] dark:text-[#8A9DB2]">
                    <span className="font-mono font-semibold text-[#0070F2] dark:text-[#4DB1FF]">
                      {item.code}
                    </span>
                    <span>·</span>
                    <span className="font-medium text-[#1D2D3E] dark:text-[#D5DCE3]">
                      {item.category}
                    </span>
                    <span>·</span>
                    <span>{item.branch}</span>
                    <span>·</span>
                    <span className="tabular-nums">{item.submittedAt}</span>
                  </div>
                  <h3 className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                    {item.title}
                  </h3>
                  <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                    Requested by{' '}
                    <span className="font-medium text-[#1D2D3E] dark:text-[#D5DCE3]">
                      {item.requester}
                    </span>{' '}
                    · {item.amountOrDetail}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {item.status === 'Pending' ? (
                    isApprover ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onDecide(item.id, 'Approved')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#188918] hover:bg-[#136E13] text-white text-xs font-semibold transition cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => onDecide(item.id, 'Rejected')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-white dark:bg-[#232A33] border border-[#D9DFE6] dark:border-[#374350] hover:bg-[#FFEFEF] hover:text-[#AA0808] hover:border-[#F7B9B9] text-[#1D2D3E] dark:text-[#EAECEE] text-xs font-semibold transition cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Return
                        </button>
                      </>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] border bg-[#FFF8EB] border-[#F4D39B] text-[#9A5B00] dark:bg-amber-950/30 dark:border-amber-800/50 dark:text-amber-300 text-xs font-semibold">
                        Pending Authorization
                      </span>
                    )
                  ) : (
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] border text-xs font-semibold ${
                        item.status === 'Approved'
                          ? 'bg-[#EBF8EE] border-[#B7E4C0] text-[#188918] dark:bg-[#188918]/20 dark:border-[#188918]/40 dark:text-[#4CD964]'
                          : 'bg-[#FFEFEF] border-[#F7B9B9] text-[#AA0808] dark:bg-[#AA0808]/20 dark:border-[#AA0808]/40 dark:text-[#FF7A7A]'
                      }`}
                    >
                      {item.status === 'Approved' ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5" />
                      )}
                      {item.status}
                    </span>
                  )}
                </div>
              </div>
            ))
            )}
          </div>
        </section>
      )}
    </div>
  );
};

export const TeamMessengerView: React.FC<{
  unreadCount: number;
  onMarkAllRead: () => void;
}> = ({ unreadCount, onMarkAllRead }) => {
  const { currentUser } = useApp();
  const effectiveUser = getEffectiveUser(currentUser);
  const [messages, setMessages] = useState<ChatMessage[]>(INITIAL_MESSAGES);
  const [activeChannel, setActiveChannel] = useState<string>('Litigation Registry');
  const [draft, setDraft] = useState<string>('');

  const channels = ['Litigation Registry', 'Mortgages & Vault', 'Firm Announcements'];
  const channelMessages = messages.filter((m) => m.channel === activeChannel);

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draft.trim();
    if (!clean) return;
    setMessages((prev) => [
      ...prev,
      {
        id: `msg-${Date.now()}`,
        channel: activeChannel,
        sender: effectiveUser.name || 'Firm Counsel',
        role: resolveRoleDisplayTitle(effectiveUser.role, effectiveUser.roleTitle, effectiveUser.roleId),
        body: clean,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        unread: false,
      },
    ]);
    setDraft('');
    if (unreadCount > 0) onMarkAllRead();
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] tracking-tight flex items-center gap-2.5">
            <MessageSquare className="w-5 h-5 text-[#0070F2] dark:text-[#4DB1FF]" />
            Team Messenger
          </h1>
          <p className="text-[13px] text-[#556B82] dark:text-[#8A9DB2] mt-1">
            Internal chambers communication across litigation, mortgages, and regional branches.
          </p>
        </div>
        {unreadCount > 0 && (
          <button
            type="button"
            onClick={onMarkAllRead}
            className="px-3.5 py-2 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#232A33] cursor-pointer self-start"
          >
            Mark {unreadCount} unread as read
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-4 bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-3.5 space-y-1.5 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2] px-2 pb-1">
            Practice Channels
          </p>
          {channels.map((ch) => {
            const isSelected = activeChannel === ch;
            const count = messages.filter((m) => m.channel === ch).length;
            return (
              <button
                key={ch}
                type="button"
                onClick={() => {
                  setActiveChannel(ch);
                  if (unreadCount > 0) onMarkAllRead();
                }}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-md text-[13px] font-medium transition cursor-pointer ${
                  isSelected
                    ? 'bg-[#EBF5FF] dark:bg-[#24394E] text-[#0070F2] dark:text-[#EAECEE] font-semibold border border-[#B3D7FF] dark:border-[#0070F2]/50'
                    : 'text-[#1D2D3E] dark:text-[#D5DCE3] hover:bg-[#F5F6F7] dark:hover:bg-[#232A33] border border-transparent'
                }`}
              >
                <span className="truncate">{ch}</span>
                <span
                  className={`text-xs font-mono tabular-nums px-1.5 py-0.5 rounded-[4px] ${
                    isSelected
                      ? 'bg-[#0070F2] text-white'
                      : 'text-[#556B82] dark:text-[#8A9DB2] bg-[#F5F6F7] dark:bg-[#171C22]'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="lg:col-span-8 bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg flex flex-col min-h-[420px] shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
          <div className="px-5 py-3.5 border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE]">{activeChannel}</h2>
            <span className="text-xs text-[#188918] dark:text-[#4CD964] font-semibold">
              Encrypted Firm Channel
            </span>
          </div>

          <div className="flex-1 p-5 space-y-4 overflow-y-auto">
            {channelMessages.length === 0 ? (
              <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center px-4">
                <p className="text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                  No messages in {activeChannel} yet.
                </p>
                <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-1">
                  Send a message below to start a conversation in this channel.
                </p>
              </div>
            ) : (
            channelMessages.map((msg) => (
              <div
                key={msg.id}
                className="space-y-1 pb-3 border-b border-[#E5E8EC] dark:border-[#2E3742] last:border-0"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                      {msg.sender}
                    </span>
                    <span className="text-[#8A9DB2]">·</span>
                    <span className="text-[#556B82] dark:text-[#8A9DB2]">{msg.role}</span>
                  </div>
                  <span className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                    {msg.timestamp}
                  </span>
                </div>
                <p className="text-[13px] text-[#1D2D3E] dark:text-[#D5DCE3] leading-relaxed">
                  {msg.body}
                </p>
              </div>
            ))
            )}
          </div>

          <form
            onSubmit={handleSend}
            className="p-4 border-t border-[#E5E8EC] dark:border-[#2E3742] flex items-center gap-2.5 bg-[#F5F6F7]/50 dark:bg-[#171C22]/50"
          >
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={`Message ${activeChannel}...`}
              className="flex-1 bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] rounded-md px-3.5 py-2 text-[13px] text-[#1D2D3E] dark:text-[#EAECEE] placeholder:text-[#556B82] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0070F2] hover:bg-[#0057D2] active:bg-[#0040B0] text-white text-xs font-semibold transition cursor-pointer shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              Send
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};

function formatSessionTimestamp(iso?: string): { date: string; time: string; relative: string } {
  if (!iso) return { date: '—', time: '—', relative: 'Unknown' };
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return { date: iso, time: '', relative: '' };
  }

  const date = parsed.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const time = parsed.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const diffSec = Math.max(0, Math.floor((Date.now() - parsed.getTime()) / 1000));
  let relative = 'Just now';
  if (diffSec >= 86400) {
    const days = Math.floor(diffSec / 86400);
    relative = `${days}d ago`;
  } else if (diffSec >= 3600) {
    const hrs = Math.floor(diffSec / 3600);
    relative = `${hrs}h ago`;
  } else if (diffSec >= 60) {
    const mins = Math.floor(diffSec / 60);
    relative = `${mins}m ago`;
  }

  return { date, time, relative };
}

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export const AuditTrailSecurityView: React.FC = () => {
  const { auditLogs, currentUser, setActiveTab } = useApp();
  const effectiveUser = getEffectiveUser(currentUser);
  const isAdmin = isUserAdmin(effectiveUser);

  const [activeSection, setActiveSection] = useState<'sessions' | 'activity'>('sessions');
  const [sessions, setSessions] = useState<UserLoginSession[]>([]);
  const [isLoadingSessions, setIsLoadingSessions] = useState<boolean>(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'Active' | 'Revoked'>('ALL');
  const [deviceFilter, setDeviceFilter] = useState<'ALL' | 'Desktop' | 'Mobile' | 'Tablet'>('ALL');

  const loadSessions = useCallback(async () => {
    setIsLoadingSessions(true);
    setSessionsError(null);
    try {
      await recordCurrentUserSession(effectiveUser);
      const result = await fetchLoginSessions(effectiveUser);
      if (result.error) {
        setSessionsError(result.error);
      }
      setSessions(result.sessions);
    } finally {
      setIsLoadingSessions(false);
    }
  }, [effectiveUser?.id, effectiveUser?.email, effectiveUser?.role, effectiveUser?.branchId]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const filteredSessions = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return sessions.filter((s) => {
      if (statusFilter !== 'ALL' && s.status !== statusFilter) return false;
      if (deviceFilter !== 'ALL' && s.deviceType !== deviceFilter) return false;
      if (!q) return true;
      return (
        s.userName.toLowerCase().includes(q) ||
        s.userEmail.toLowerCase().includes(q) ||
        s.userRole.toLowerCase().includes(q) ||
        s.ipAddress.toLowerCase().includes(q) ||
        s.deviceLabel.toLowerCase().includes(q) ||
        s.browser.toLowerCase().includes(q) ||
        s.os.toLowerCase().includes(q) ||
        s.branch.toLowerCase().includes(q)
      );
    });
  }, [sessions, searchTerm, statusFilter, deviceFilter]);

  const sessionMetrics = useMemo(() => {
    const total = sessions.length;
    const activeCount = sessions.filter((s) => s.status === 'Active').length;
    const uniqueUsers = new Set(
      sessions.map((s) => (s.userEmail || s.userId || s.userName).toLowerCase()).filter(Boolean)
    ).size;
    const distinctIps = new Set(
      sessions
        .map((s) => s.ipAddress)
        .filter((ip) => Boolean(ip) && ip !== 'Unknown IP' && ip !== 'Recorded via Auth')
    ).size;
    return { total, activeCount, uniqueUsers, distinctIps };
  }, [sessions]);

  const handleRevokeSession = async (session: UserLoginSession) => {
    if (!isAdmin || revokingId) return;
    setRevokingId(session.id);
    setSessionNotice(null);
    const res = await revokeUserSession(session.id, effectiveUser);
    setRevokingId(null);

    if (!res.success) {
      setSessionNotice({
        type: 'error',
        text: res.error || 'Could not revoke this session.',
      });
      return;
    }

    setSessions((prev) =>
      prev.map((item) => (item.id === session.id ? { ...item, status: 'Revoked' } : item))
    );
    setSessionNotice({
      type: 'success',
      text: `Session for ${session.userName} (${session.ipAddress}) has been revoked and logged.`,
    });
  };

  const handleExportCsv = () => {
    const headers = [
      'Session ID',
      'User Name',
      'Email',
      'Role',
      'Branch',
      'IP Address',
      'Device Type',
      'Browser',
      'Operating System',
      'Login Timestamp (ISO)',
      'Last Active (ISO)',
      'Status',
      'Database Source',
    ];
    const rows = filteredSessions.map((s) => [
      s.id,
      s.userName,
      s.userEmail,
      s.userRole,
      s.branch,
      s.ipAddress,
      s.deviceType,
      s.browser,
      s.os,
      s.loginAt,
      s.lastActiveAt,
      s.status,
      s.source,
    ]);

    const csvLines = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
    const blob = new Blob([csvLines], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `mk_session_audit_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const renderDeviceIcon = (deviceType: UserLoginSession['deviceType']) => {
    if (deviceType === 'Mobile') return <Smartphone className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF]" />;
    if (deviceType === 'Tablet') return <Tablet className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF]" />;
    return <Monitor className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF]" />;
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] tracking-tight flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#0070F2] dark:text-[#4DB1FF]" />
            Audit Trail &amp; Security Governance
          </h1>
          <p className="text-[13px] text-[#556B82] dark:text-[#8A9DB2] mt-1">
            Login session telemetry, IP and device verification, compliance activity log, and role access governance.
          </p>
        </div>

        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('roles')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#232A33] cursor-pointer transition-colors"
            >
              <Users className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF]" />
              Access Roles &amp; Staff
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('synchub')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#232A33] cursor-pointer transition-colors"
            >
              <Network className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF]" />
              Branch Sync Hub
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold cursor-pointer transition-colors"
            >
              <Sliders className="w-3.5 h-3.5" />
              System Settings
            </button>
          </div>
        )}
      </div>

      {/* SAP Fiori Tab Bar */}
      <div className="border-b border-[#D9DFE6] dark:border-[#2E3742] flex items-center gap-1 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveSection('sessions')}
          className={`inline-flex items-center gap-2 px-4 py-3 text-[13px] font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
            activeSection === 'sessions'
              ? 'border-[#0070F2] dark:border-[#4DB1FF] text-[#0070F2] dark:text-[#4DB1FF]'
              : 'border-transparent text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
          }`}
        >
          <KeyRound className="w-4 h-4" />
          Session Management
          <span
            className={`px-1.5 py-0.5 rounded-[4px] text-[11px] font-mono font-semibold tabular-nums ${
              activeSection === 'sessions'
                ? 'bg-[#EBF5FF] text-[#0070F2] dark:bg-[#0070F2]/20 dark:text-[#4DB1FF]'
                : 'bg-[#EBEEF2] text-[#556B82] dark:bg-[#232A33] dark:text-[#A9B7C6]'
            }`}
          >
            {sessions.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSection('activity')}
          className={`inline-flex items-center gap-2 px-4 py-3 text-[13px] font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
            activeSection === 'activity'
              ? 'border-[#0070F2] dark:border-[#4DB1FF] text-[#0070F2] dark:text-[#4DB1FF]'
              : 'border-transparent text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
          }`}
        >
          <Activity className="w-4 h-4" />
          Activity &amp; Compliance Log
          <span
            className={`px-1.5 py-0.5 rounded-[4px] text-[11px] font-mono font-semibold tabular-nums ${
              activeSection === 'activity'
                ? 'bg-[#EBF5FF] text-[#0070F2] dark:bg-[#0070F2]/20 dark:text-[#4DB1FF]'
                : 'bg-[#EBEEF2] text-[#556B82] dark:bg-[#232A33] dark:text-[#A9B7C6]'
            }`}
          >
            {auditLogs.length}
          </span>
        </button>
      </div>

      {activeSection === 'sessions' ? (
        <div className="space-y-5">
          {/* SAP Analytical KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-4 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Total Login Sessions
              </p>
              <p className="text-2xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-1 tabular-nums">
                {sessionMetrics.total}
              </p>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Queried from firm database
              </p>
            </div>

            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-4 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Active Sessions
              </p>
              <p className="text-2xl font-bold text-[#188918] dark:text-[#4CD964] mt-1 tabular-nums">
                {sessionMetrics.activeCount}
              </p>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Verified open staff logins
              </p>
            </div>

            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-4 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Unique Staff Accounts
              </p>
              <p className="text-2xl font-bold text-[#0070F2] dark:text-[#4DB1FF] mt-1 tabular-nums">
                {sessionMetrics.uniqueUsers}
              </p>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Authenticated identities
              </p>
            </div>

            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-4 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Distinct IP Addresses
              </p>
              <p className="text-2xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-1 tabular-nums">
                {sessionMetrics.distinctIps}
              </p>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Observed network endpoints
              </p>
            </div>
          </div>

          {sessionNotice && (
            <div
              className={`px-4 py-3 rounded-lg border text-xs font-medium flex items-center justify-between gap-3 ${
                sessionNotice.type === 'success'
                  ? 'bg-[#EBF8EE] dark:bg-[#188918]/20 border-[#B7E4C0] dark:border-[#188918]/40 text-[#188918] dark:text-[#4CD964]'
                  : 'bg-[#FFEFEF] dark:bg-[#AA0808]/20 border-[#F7B9B9] dark:border-[#AA0808]/40 text-[#AA0808] dark:text-[#FF7A7A]'
              }`}
            >
              <span className="flex items-center gap-2">
                {sessionNotice.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                {sessionNotice.text}
              </span>
              <button
                type="button"
                onClick={() => setSessionNotice(null)}
                className="text-xs underline opacity-80 hover:opacity-100 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* SAP Smart Table Card */}
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
            {/* Toolbar */}
            <div className="px-5 py-3.5 border-b border-[#E5E8EC] dark:border-[#2E3742] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-[#556B82] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search user, email, IP address, browser, or OS..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-[#F5F6F7] dark:bg-[#171C22] text-[#1D2D3E] dark:text-[#EAECEE] placeholder:text-[#556B82] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/20 focus:border-[#0070F2]"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter by session status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'Active' | 'Revoked')}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#171C22] text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
                >
                  <option value="ALL">All Statuses</option>
                  <option value="Active">Active</option>
                  <option value="Revoked">Revoked</option>
                </select>

                <select
                  aria-label="Filter by device type"
                  value={deviceFilter}
                  onChange={(e) => setDeviceFilter(e.target.value as 'ALL' | 'Desktop' | 'Mobile' | 'Tablet')}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#171C22] text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
                >
                  <option value="ALL">All Devices</option>
                  <option value="Desktop">Desktop</option>
                  <option value="Mobile">Mobile</option>
                  <option value="Tablet">Tablet</option>
                </select>

                <button
                  type="button"
                  onClick={() => void loadSessions()}
                  disabled={isLoadingSessions}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#232A33] text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#2E3742] disabled:opacity-50 cursor-pointer transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingSessions ? 'animate-spin' : ''}`} />
                  Refresh
                </button>

                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={filteredSessions.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[#0070F2] hover:bg-[#0057D2] text-white disabled:opacity-50 cursor-pointer transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export CSV
                </button>
              </div>
            </div>

            {sessionsError ? (
              <div className="p-8 text-center space-y-3">
                <AlertCircle className="w-7 h-7 text-[#AA0808] mx-auto" />
                <p className="text-sm font-medium text-[#1D2D3E] dark:text-[#EAECEE]">{sessionsError}</p>
                <button
                  type="button"
                  onClick={() => void loadSessions()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#0070F2] text-white text-xs font-semibold hover:bg-[#0057D2] cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry Database Query
                </button>
              </div>
            ) : isLoadingSessions && sessions.length === 0 ? (
              <div className="p-10 text-center text-sm text-[#556B82] dark:text-[#8A9DB2] flex items-center justify-center gap-2.5">
                <Loader2 className="w-4 h-4 animate-spin text-[#0070F2] dark:text-[#4DB1FF]" />
                Querying login session metadata from database...
              </div>
            ) : filteredSessions.length === 0 ? (
              <div className="p-10 text-center text-sm text-[#556B82] dark:text-[#8A9DB2]">
                No login sessions match your current filter criteria.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#F5F6F7] dark:bg-[#171C22] border-b border-[#E5E8EC] dark:border-[#2E3742] text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                      <th className="py-3 px-5">User &amp; Role</th>
                      <th className="py-3 px-4">IP Address</th>
                      <th className="py-3 px-4">Device Info</th>
                      <th className="py-3 px-4">Login Timestamp</th>
                      <th className="py-3 px-5 text-right">Status &amp; Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] text-xs">
                    {filteredSessions.map((session) => {
                      const ts = formatSessionTimestamp(session.loginAt);
                      const initials = (session.userName || 'FS')
                        .split(/\s+/)
                        .filter(Boolean)
                        .slice(0, 2)
                        .map((part) => part[0]?.toUpperCase() || '')
                        .join('');

                      return (
                        <tr
                          key={session.id}
                          className="hover:bg-[#EBF5FF]/55 dark:hover:bg-[#24394E]/40 transition-colors"
                        >
                          {/* User & Role */}
                          <td className="py-3.5 px-5 align-top">
                            <div className="flex items-start gap-3">
                              <div className="w-8 h-8 rounded-md bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0070F2] dark:text-[#4DB1FF] font-bold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                                {initials || 'MK'}
                              </div>
                              <div className="min-w-0">
                                <p className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                                  {session.userName}
                                </p>
                                {session.userEmail && (
                                  <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] truncate">
                                    {session.userEmail}
                                  </p>
                                )}
                                <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5 truncate">
                                  {session.userRole} · {session.branch}
                                </p>
                              </div>
                            </div>
                          </td>

                          {/* IP Address */}
                          <td className="py-3.5 px-4 align-top whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">
                              <Globe className="w-3.5 h-3.5 text-[#556B82] shrink-0" />
                              {session.ipAddress}
                            </div>
                            <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                              {session.source}
                            </p>
                          </td>

                          {/* Device Info */}
                          <td className="py-3.5 px-4 align-top">
                            <div
                              className="flex items-start gap-2.5 max-w-[260px]"
                              title={session.userAgent || session.deviceLabel}
                            >
                              <div className="w-7 h-7 rounded-md bg-[#F5F6F7] dark:bg-[#171C22] border border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-center shrink-0 mt-0.5">
                                {renderDeviceIcon(session.deviceType)}
                              </div>
                              <div className="min-w-0">
                                <p className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                                  {session.deviceLabel}
                                </p>
                                <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                                  {session.deviceType} · {session.os}
                                </p>
                              </div>
                            </div>
                          </td>

                          {/* Login Timestamp */}
                          <td className="py-3.5 px-4 align-top whitespace-nowrap">
                            <div className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">
                              {ts.date}
                              {ts.time ? ` · ${ts.time}` : ''}
                            </div>
                            <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5 flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {ts.relative}
                            </div>
                          </td>

                          {/* Status & Action */}
                          <td className="py-3.5 px-5 align-top text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-2">
                              {session.status === 'Revoked' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-[4px] bg-[#FFEFEF] dark:bg-[#AA0808]/20 border border-[#F7B9B9] dark:border-[#AA0808]/40 text-[#AA0808] dark:text-[#FF7A7A] text-[11px] font-semibold">
                                  <XCircle className="w-3 h-3" />
                                  Revoked
                                </span>
                              ) : session.isCurrentSession ? (
                                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-[4px] bg-[#EBF5FF] dark:bg-[#0070F2]/20 border border-[#B3D7FF] dark:border-[#0070F2]/40 text-[#0070F2] dark:text-[#4DB1FF] text-[11px] font-semibold">
                                  <CheckCircle2 className="w-3 h-3" />
                                  Current Session
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-[4px] bg-[#EBF8EE] dark:bg-[#188918]/20 border border-[#B7E4C0] dark:border-[#188918]/40 text-[#188918] dark:text-[#4CD964] text-[11px] font-semibold">
                                  <CheckCircle2 className="w-3 h-3" />
                                  Active
                                </span>
                              )}

                              {isAdmin && session.status === 'Active' && !session.isCurrentSession && (
                                <button
                                  type="button"
                                  disabled={revokingId === session.id}
                                  onClick={() => void handleRevokeSession(session)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[4px] border border-[#F7B9B9] dark:border-[#AA0808]/40 text-[#AA0808] dark:text-[#FF7A7A] hover:bg-[#FFEFEF] dark:hover:bg-[#AA0808]/20 text-[11px] font-semibold disabled:opacity-50 cursor-pointer transition-colors"
                                >
                                  {revokingId === session.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Ban className="w-3 h-3" />
                                  )}
                                  Revoke
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="px-5 py-3 border-t border-[#E5E8EC] dark:border-[#2E3742] bg-[#F5F6F7]/70 dark:bg-[#171C22]/70 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
              <span>
                Showing <strong className="text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">{filteredSessions.length}</strong> of{' '}
                <strong className="text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">{sessions.length}</strong> login session records
              </span>
              <span>IP addresses &amp; device profiles verified server-side</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
          <div className="px-5 py-3.5 border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] flex items-center gap-2">
              <Lock className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF]" />
              Recent Security &amp; Matter Events ({auditLogs.length})
            </h2>
            <span className="text-xs text-[#556B82] dark:text-[#8A9DB2]">Role-Based Access Control Enforced</span>
          </div>

          {auditLogs.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#556B82] dark:text-[#8A9DB2]">
              No audit events recorded in this session yet. Actions on case files, vault custody, and staff permissions will appear here automatically.
            </div>
          ) : (
            <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
              {auditLogs.slice(0, 20).map((log) => (
                <div key={log.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs hover:bg-[#EBF5FF]/40 dark:hover:bg-[#24394E]/30">
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                      {log.action}{' '}
                      <span className="font-normal text-[#556B82] dark:text-[#8A9DB2]">
                        · {log.performed_by || log.user_email || 'Authorized Staff'}
                      </span>
                    </p>
                    <p className="text-[#556B82] dark:text-[#8A9DB2] truncate">
                      {log.case_number ? `Case ${log.case_number}` : 'System Event'}
                      {log.branch ? ` · ${log.branch}` : ''}
                      {log.user_role ? ` · ${log.user_role}` : ''}
                    </p>
                  </div>
                  <span className="text-[#556B82] dark:text-[#8A9DB2] tabular-nums shrink-0 flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    {log.created_at ? new Date(log.created_at).toLocaleString() : 'Recent'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
