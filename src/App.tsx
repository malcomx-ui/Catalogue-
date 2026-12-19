/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, useState, useCallback, useMemo, useEffect, useRef } from 'react';
import {
  lazyWithRetry,
  isDynamicImportError,
  clearChunkReloadGuard,
} from './utils/lazyWithRetry';
import { AppProvider, useApp } from './context/AppContext';
import { DashboardLayout } from './components/DashboardLayout';
import { StaffDashboard } from './components/StaffDashboard';
import type { ApprovalWorkflowItem } from './components/ErpWorkspaceViews';
import type {
  ApprovalActionType,
  CashRequisitionItem,
  CreateCashRequisitionInput,
  RequisitionNotification,
} from './lib/cashRequisitionStore';
import {
  loadLocalRequisitions,
  saveLocalRequisitions,
  loadLocalNotifications,
  saveLocalNotifications,
  applyRequisitionDecision,
  buildSubmissionRequisitionNotification,
  formatRequisitionMoney,
  resolveRequisitionItemStatus,
  fetchRequisitionsFromPocketBase,
  createRequisitionInPocketBase,
  updateRequisitionStatusInPocketBase,
  isRequisitionAssignedToApprover,
  isRequisitionNotificationForUser,
  isUserInRequisitionApprovalProcess,
  hasRequisitionSuperAdminParityAccess,
} from './lib/cashRequisitionStore';
import { LoginScreen } from './components/auth/LoginScreen';
import UpdatePasswordPage from './components/auth/UpdatePasswordPage';
import { MobileBottomNav } from './components/common/MobileBottomNav';
import { FirstLoginPasswordModal } from './components/auth/FirstLoginPasswordModal';
import { NotificationToast } from './components/common/NotificationToast';
import { BirthdayCelebrantPopup } from './components/common/BirthdayCelebrantPopup';
import { isUserAdmin, isStrictSuperAdmin, getEffectiveUser } from './lib/supabase';
import { pb } from './lib/pocketbase';
import { resolveRoleDisplayTitle } from './types';
import {
  isSuperAdminUser,
  isManagingPartnerUser,
  canAccessHrManagement,
  isPilotTesterUser,
  canAccessApprovalsNav,
  canAccessRestrictedWorkflowNav,
  canAccessCashRequisitionsNav,
  canApproveCashRequisitions,
  isAdminFinanceAssistantUser,
  isFinanceAssistantUser,
  syncAdminFinanceLeaveStatusFromPocketBase,
  ADMIN_FINANCE_LEAVE_UPDATED_EVENT,
} from './lib/hrSupabase';
import {
  countPendingLeaveApprovalsForActor,
  loadAllLeaveRequestsMerged,
  LEAVE_STATUS_CHANGED_EVENT,
  LEAVE_WORKFLOW_UPDATED_EVENT,
} from './lib/leaveWorkflow';
import { STAFF_EMPLOYEES_UPDATED_EVENT } from './lib/staffEmployeeLink';
import { showCleanMessage } from './utils/notification';
import {
  checkAndTriggerUpcomingBirthdayToasts,
  clearPendingBirthdayCelebrantPopup,
  STAFF_BIRTHDAYS_UPDATED_EVENT,
} from './utils/birthdayAlerts';
import './utils/testRls';
import './services/caseService';
import './services/reportService';
import { recordCurrentUserSession } from './services/sessionService';

const INITIAL_APPROVAL_ITEMS: ApprovalWorkflowItem[] = [];

const MyWorkspaceView = lazyWithRetry(
  () => import('./components/legal-team/MyWorkspaceView').then((m) => ({ default: m.MyWorkspaceView })),
  'MyWorkspaceView'
);
const ApprovalsQueueView = lazyWithRetry(
  () => import('./components/ErpWorkspaceViews').then((m) => ({ default: m.ApprovalsQueueView })),
  'ApprovalsQueueView'
);
const TeamMessengerView = lazyWithRetry(
  () => import('./components/ErpWorkspaceViews').then((m) => ({ default: m.TeamMessengerView })),
  'TeamMessengerView'
);
const MailWorkspace = lazyWithRetry(
  () => import('./components/mail/MailWorkspace').then((m) => ({ default: m.MailWorkspace })),
  'MailWorkspace'
);
const AuditTrailSecurityView = lazyWithRetry(
  () => import('./components/ErpWorkspaceViews').then((m) => ({ default: m.AuditTrailSecurityView })),
  'AuditTrailSecurityView'
);
const AnnouncementsHub = lazyWithRetry(
  () => import('./components/AnnouncementsHub'),
  'AnnouncementsHub'
);
const CashRequisitionModule = lazyWithRetry(
  () => import('./components/CashRequisitionModule'),
  'CashRequisitionModule'
);
const CaseList = lazyWithRetry(
  () => import('./components/catalogue/CaseList').then((m) => ({ default: m.CaseList })),
  'CaseList'
);
const CaseDetailModal = lazyWithRetry(
  () => import('./components/catalogue/CaseDetailModal').then((m) => ({ default: m.CaseDetailModal })),
  'CaseDetailModal'
);
const NewCaseModal = lazyWithRetry(
  () => import('./components/catalogue/NewCaseModal').then((m) => ({ default: m.NewCaseModal })),
  'NewCaseModal'
);
const ImportExcelModal = lazyWithRetry(
  () => import('./components/catalogue/ImportExcelModal'),
  'ImportExcelModal'
);
const PrintableCauseSheet = lazyWithRetry(
  () => import('./components/reports/PrintableCauseSheet').then((m) => ({ default: m.PrintableCauseSheet })),
  'PrintableCauseSheet'
);
const CpanelMigrationModal = lazyWithRetry(
  () =>
    import('./components/common/CpanelMigrationModal').then((m) => ({
      default: m.CpanelMigrationModal,
    })),
  'CpanelMigrationModal'
);
const CauseListDiary = lazyWithRetry(
  () => import('./components/causelist/CauseListDiary').then((m) => ({ default: m.CauseListDiary })),
  'CauseListDiary'
);
const BranchSyncHub = lazyWithRetry(
  () => import('./components/synchub/BranchSyncHub').then((m) => ({ default: m.BranchSyncHub })),
  'BranchSyncHub'
);
const ConflictChecker = lazyWithRetry(
  () => import('./components/conflicts/ConflictChecker').then((m) => ({ default: m.ConflictChecker })),
  'ConflictChecker'
);
const DocumentRepository = lazyWithRetry(
  () =>
    import('./components/documents/DocumentRepository').then((m) => ({
      default: m.DocumentRepository,
    })),
  'DocumentRepository'
);
const LitigationAnalytics = lazyWithRetry(
  () => import('./components/analytics/LitigationAnalytics'),
  'LitigationAnalytics'
);
const AccessRolesManager = lazyWithRetry(
  () => import('./components/admin/AccessRolesManager').then((m) => ({ default: m.AccessRolesManager })),
  'AccessRolesManager'
);
const SystemSettingsManager = lazyWithRetry(
  () =>
    import('./components/admin/SystemSettingsManager').then((m) => ({
      default: m.SystemSettingsManager,
    })),
  'SystemSettingsManager'
);
const DebtRecoveryPlaceholder = lazyWithRetry(
  () =>
    import('./components/modules/DebtRecoveryPlaceholder').then((m) => ({
      default: m.DebtRecoveryPlaceholder,
    })),
  'DebtRecoveryPlaceholder'
);
const MortgagesModule = lazyWithRetry(
  () => import('./components/modules/MortgagesModule'),
  'MortgagesModule'
);
const ClientsDirectory = lazyWithRetry(
  () => import('./components/litigation/ClientsDirectory'),
  'ClientsDirectory'
);
const BranchesDirectory = lazyWithRetry(
  () => import('./components/branches/BranchesDirectory'),
  'BranchesDirectory'
);
const LegalTeamDashboard = lazyWithRetry(
  () => import('./components/legal-team/LegalTeamDashboard'),
  'LegalTeamDashboard'
);
const LockedHrModule = lazyWithRetry(
  () => import('./components/LockedHrComponents').then((m) => ({ default: m.LockedHrModule })),
  'LockedHrModule'
);

interface ModuleErrorBoundaryProps {
  resetKey: string;
  onReturnDashboard: () => void;
  children: React.ReactNode;
}

interface ModuleErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  isChunkError: boolean;
}

class ModuleErrorBoundary extends React.Component<
  ModuleErrorBoundaryProps,
  ModuleErrorBoundaryState
> {
  constructor(props: ModuleErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '', isChunkError: false };
  }

  static getDerivedStateFromError(error: unknown): ModuleErrorBoundaryState {
    const chunkErr = isDynamicImportError(error);
    const message = chunkErr
      ? 'A newer version of this module was published. Click Reload Module to fetch the latest version.'
      : error instanceof Error
      ? error.message
      : typeof error === 'string'
      ? error
      : 'Unexpected module error.';
    return { hasError: true, errorMessage: message, isChunkError: chunkErr };
  }

  componentDidUpdate(prevProps: ModuleErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: '', isChunkError: false });
    }
  }

  componentDidCatch(error: unknown, errorInfo: React.ErrorInfo) {
    console.error('Module render error captured by ModuleErrorBoundary:', error, errorInfo);
  }

  handleRetry = () => {
    if (this.state.isChunkError && typeof window !== 'undefined') {
      clearChunkReloadGuard();
      window.location.reload();
      return;
    }
    this.setState({ hasError: false, errorMessage: '', isChunkError: false });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="max-w-lg mx-auto my-12 p-6 bg-white dark:bg-slate-900 border border-[#D9DFE6] dark:border-slate-800 rounded-2xl shadow-xs text-center space-y-3">
          <h2 className="text-base font-bold text-[#1D2D3E] dark:text-slate-100">
            Unable to display this module
          </h2>
          <p className="text-xs text-[#556B82] dark:text-slate-400 leading-relaxed">
            {this.state.errorMessage || 'A runtime error occurred while rendering this view.'}
          </p>
          <div className="flex items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={this.handleRetry}
              className="px-4 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              {this.state.isChunkError ? 'Reload Module' : 'Retry Module'}
            </button>
            <button
              type="button"
              onClick={this.props.onReturnDashboard}
              className="px-4 py-2 rounded-lg border border-[#D9DFE6] dark:border-slate-700 text-[#1D2D3E] dark:text-slate-200 hover:bg-[#F5F6F7] dark:hover:bg-slate-800 text-xs font-semibold transition-colors cursor-pointer"
            >
              Return to Dashboard
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const ModuleLoadingFallback: React.FC = () => (
  <div className="flex items-center justify-center min-h-[240px] py-12 text-xs text-[#556B82] dark:text-slate-400">
    <div className="flex items-center gap-2.5">
      <span className="w-4 h-4 rounded-full border-2 border-[#0070F2]/30 border-t-[#0070F2] animate-spin" />
      <span>Loading module...</span>
    </div>
  </div>
);

const MainLayout: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    navigateToRoute,
    isAuthenticated,
    isCpanelMigrationModalOpen,
    setIsCpanelMigrationModalOpen,
    isNewCaseModalOpen,
    setIsNewCaseModalOpen,
    isImportModalOpen,
    printableCauseDate,
    selectedCase,
    currentUser,
    availableUsers,
    systemSettings,
    userPermissions,
  } = useApp();

  const [isFirstLoginModalOpen, setIsFirstLoginModalOpen] = useState(false);

  // Shared top header search state (live-filters StaffDashboard tasks, hearings, and matters)
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');

  // Shared Approvals, Cash Requisitions, Decision Notifications & Team Messenger state
  const [approvals, setApprovals] = useState<ApprovalWorkflowItem[]>(INITIAL_APPROVAL_ITEMS);
  const [cashRequisitions, setCashRequisitions] = useState<CashRequisitionItem[]>(() =>
    loadLocalRequisitions()
  );
  const [cashNotifications, setCashNotifications] = useState<RequisitionNotification[]>(() =>
    loadLocalNotifications()
  );
  const [unreadMessagesCount, setUnreadMessagesCount] = useState<number>(0);

  useEffect(() => {
    saveLocalRequisitions(cashRequisitions);
  }, [cashRequisitions]);

  useEffect(() => {
    saveLocalNotifications(cashNotifications);
  }, [cashNotifications]);

  const requisitionDirectoryUsersRef = useRef(availableUsers);
  requisitionDirectoryUsersRef.current = availableUsers;
  const lastAutoRequisitionRefreshAtRef = useRef<number>(0);

  const refreshCashRequisitions = useCallback(
    async (identityOverride?: {
      requesterId?: string;
      requesterIds?: Array<string | null | undefined>;
      requesterEmail?: string;
      requesterName?: string;
    }) => {
      lastAutoRequisitionRefreshAtRef.current = Date.now();
      const effUser = getEffectiveUser(currentUser);
      const pbRecord = (pb?.authStore?.record as Record<string, any> | null) || null;
      const pbAuthId = String(pbRecord?.id || '').trim();
      const effEmailLower = String(
        identityOverride?.requesterEmail || effUser?.email || pbRecord?.email || ''
      )
        .trim()
        .toLowerCase();
      const matchedDirectoryUser = (requisitionDirectoryUsersRef.current || []).find((u) => {
        const uIds = [u.id, (u as any).userId, (u as any).employeeId]
          .map((v) => String(v || '').trim())
          .filter(Boolean);
        if (effUser?.id && uIds.includes(String(effUser.id).trim())) return true;
        if (pbAuthId && uIds.includes(pbAuthId)) return true;
        const uEmail = String(u.email || '').trim().toLowerCase();
        return Boolean(effEmailLower && uEmail && uEmail === effEmailLower);
      });
      const remote = await fetchRequisitionsFromPocketBase({
        requesterId:
          identityOverride?.requesterId ||
          effUser?.id ||
          (effUser as any)?.employeeId ||
          pbAuthId ||
          undefined,
        requesterIds: [
          ...(Array.isArray(identityOverride?.requesterIds) ? identityOverride.requesterIds : []),
          effUser?.id,
          (effUser as any)?.employeeId,
          (effUser as any)?.employee_id,
          (effUser as any)?.userId,
          matchedDirectoryUser?.id,
          (matchedDirectoryUser as any)?.userId,
          (matchedDirectoryUser as any)?.employeeId,
          (matchedDirectoryUser as any)?.employee_id,
          pbAuthId,
        ],
        requesterEmail:
          identityOverride?.requesterEmail ||
          effUser?.email ||
          matchedDirectoryUser?.email ||
          pbRecord?.email ||
          undefined,
        requesterName:
          identityOverride?.requesterName ||
          effUser?.name ||
          matchedDirectoryUser?.name ||
          pbRecord?.name ||
          pbRecord?.full_name ||
          undefined,
        onPreliminary: (preliminary) => {
          setCashRequisitions(preliminary);
        },
      });
      if (remote !== null) {
        setCashRequisitions(remote);
      }
    },
    [currentUser]
  );

  // Optional non-blocking sync with shared PocketBase client once authenticated
  useEffect(() => {
    if (!isAuthenticated) return;
    void refreshCashRequisitions();
    const onFocus = () => {
      if (Date.now() - lastAutoRequisitionRefreshAtRef.current < 2500) return;
      void refreshCashRequisitions();
    };
    window.addEventListener('focus', onFocus);
    const interval = window.setInterval(() => {
      void refreshCashRequisitions();
    }, 35000);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(interval);
    };
  }, [isAuthenticated, refreshCashRequisitions]);

  useEffect(() => {
    if (
      !isAuthenticated ||
      !['cash_requisitions', 'hr', 'my_workspace', 'legal_team', 'approvals'].includes(activeTab)
    ) {
      return;
    }
    if (Date.now() - lastAutoRequisitionRefreshAtRef.current < 2500) {
      return;
    }
    void refreshCashRequisitions();
  }, [isAuthenticated, activeTab, refreshCashRequisitions]);

  const [pendingLeaveApprovalsCount, setPendingLeaveApprovalsCount] = useState<number>(0);

  // Unified approval items passed to Staff / Legal Team Member Workspaces
  const unifiedApprovalsForStaff = useMemo<ApprovalWorkflowItem[]>(() => {
    const mappedCash: ApprovalWorkflowItem[] = cashRequisitions.map((req) => {
      const latestLog = req.logs[req.logs.length - 1];
      const normalizedStatus = resolveRequisitionItemStatus(req);
      const mappedStatus: ApprovalWorkflowItem['status'] =
        normalizedStatus === 'Approved'
          ? 'Approved'
          : normalizedStatus === 'Declined' || normalizedStatus === 'Canceled'
          ? 'Rejected'
          : 'Pending';
      return {
        id: `cash-${req.id}`,
        code: req.referenceCode,
        title: `${req.activityName || req.purpose} (${normalizedStatus})`,
        category: 'Cash Requisition',
        requester: req.requesterName,
        branch: req.branch,
        submittedAt: req.createdAt,
        amountOrDetail: `${formatRequisitionMoney(req.totalAmount ?? req.amount, 'UGX')}${
          req.dateRequired ? ` · Required ${req.dateRequired}` : ''
        }${latestLog?.reason ? ` · Note: ${latestLog.reason}` : ''}`,
        status: mappedStatus,
      };
    });
    return [...mappedCash, ...approvals];
  }, [cashRequisitions, approvals]);

  const handleApprovalDecision = useCallback(
    (id: string, decision: 'Approved' | 'Rejected') => {
      if (id.startsWith('cash-')) {
        const effUser = getEffectiveUser(currentUser);
        if (
          canAccessCashRequisitionsNav(effUser) ||
          hasRequisitionSuperAdminParityAccess(effUser, availableUsers)
        ) {
          setActiveTab('cash_requisitions');
        } else if (canAccessHrManagement(effUser)) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('mk_open_hr_subtab', { detail: 'erequisition' })
            );
          }
          setActiveTab('hr');
        } else {
          setActiveTab('my_workspace');
        }
        showCleanMessage(
          'Cash requisitions require a mandatory decision reason — complete review in MK eRequisition.',
          'info'
        );
        return;
      }
      setApprovals((prev) => prev.map((a) => (a.id === id ? { ...a, status: decision } : a)));
      showCleanMessage(
        `Workflow item marked as ${decision}.`,
        decision === 'Approved' ? 'success' : 'warning'
      );
    },
    [currentUser, availableUsers, setActiveTab]
  );

  // Preserve mk_case_catalogue_cases_v2 snapshot for instant UI hydration; only clear legacy obsolete keys once
  React.useEffect(() => {
    if (!isAuthenticated) return;
    try {
      localStorage.removeItem('cached_cases');
    } catch {}
  }, [isAuthenticated]);

  React.useEffect(() => {
    if (isAuthenticated && currentUser.mustChangePassword) {
      setIsFirstLoginModalOpen(true);
    }
  }, [isAuthenticated, currentUser.mustChangePassword]);

  const [isPasswordRecovery, setIsPasswordRecovery] = React.useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const hash = window.location.hash || '';
      const path = window.location.pathname || '';
      const search = window.location.search || '';
      return (
        hash.includes('type=recovery') ||
        hash.includes('confirm-password-reset') ||
        hash.includes('reset-password') ||
        hash.includes('update-password') ||
        path.includes('update-password') ||
        path.includes('reset-password') ||
        path.includes('confirm-password-reset') ||
        search.includes('type=recovery') ||
        (search.includes('token=') && (path.includes('reset') || path.includes('password')))
      );
    }
    return false;
  });

  React.useEffect(() => {
    const checkRecoveryUrl = () => {
      if (typeof window === 'undefined') return;
      const hash = window.location.hash || '';
      const path = window.location.pathname || '';
      const search = window.location.search || '';
      if (
        hash.includes('type=recovery') ||
        hash.includes('confirm-password-reset') ||
        hash.includes('reset-password') ||
        hash.includes('update-password') ||
        path.includes('update-password') ||
        path.includes('reset-password') ||
        path.includes('confirm-password-reset') ||
        search.includes('type=recovery') ||
        (search.includes('token=') && (path.includes('reset') || path.includes('password')))
      ) {
        setIsPasswordRecovery(true);
      }
    };
    window.addEventListener('hashchange', checkRecoveryUrl);
    return () => {
      window.removeEventListener('hashchange', checkRecoveryUrl);
    };
  }, []);

  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const isAdmin = isUserAdmin(effectiveUser);
  const isPartnerOrSuperadmin = Boolean(
    isAdmin ||
      effectiveUser?.isSuperAdmin ||
      effectiveUser?.role === 'partner' ||
      effectiveUser?.role === 'super_admin' ||
      effectiveUser?.role === 'superadmin' ||
      effectiveUser?.role === 'managing_partner' ||
      effectiveUser?.role?.toLowerCase().includes('partner')
  );

  const [adminFinanceLeaveTick, setAdminFinanceLeaveTick] = useState(0);

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    const syncDelegation = () => {
      void syncAdminFinanceLeaveStatusFromPocketBase().then(() => {
        setAdminFinanceLeaveTick((v) => v + 1);
      });
    };
    syncDelegation();
    const onDelegationUpdated = () => setAdminFinanceLeaveTick((v) => v + 1);
    if (typeof window !== 'undefined') {
      window.addEventListener(ADMIN_FINANCE_LEAVE_UPDATED_EVENT, onDelegationUpdated);
      window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, syncDelegation);
      window.addEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, syncDelegation);
      return () => {
        window.removeEventListener(ADMIN_FINANCE_LEAVE_UPDATED_EVENT, onDelegationUpdated);
        window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, syncDelegation);
        window.removeEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, syncDelegation);
      };
    }
    return undefined;
  }, [isAuthenticated]);

  const isSuperAdmin = isSuperAdminUser(effectiveUser);
  const isManagingPartner = isManagingPartnerUser(effectiveUser);
  const isStrictSuper = isStrictSuperAdmin(effectiveUser);
  const isOnlyFinanceAssistant = isFinanceAssistantUser(effectiveUser);
  const canOpenHr = useMemo(() => {
    void adminFinanceLeaveTick;
    return canAccessHrManagement(effectiveUser);
  }, [effectiveUser, adminFinanceLeaveTick]);
  const pbAuthRecord = (pb?.authStore?.record as Record<string, any> | null) || null;
  const hasRequisitionParityAccess = useMemo(
    () =>
      hasRequisitionSuperAdminParityAccess(
        {
          id: effectiveUser?.id || pbAuthRecord?.id || null,
          userId: (effectiveUser as any)?.userId || effectiveUser?.id || pbAuthRecord?.id || null,
          employeeId:
            (effectiveUser as any)?.employeeId ||
            (effectiveUser as any)?.employee_id ||
            pbAuthRecord?.employee_id ||
            null,
          email: effectiveUser?.email || pbAuthRecord?.email || null,
          name: effectiveUser?.name || pbAuthRecord?.name || pbAuthRecord?.full_name || null,
          role: effectiveUser?.role || pbAuthRecord?.role || null,
          roleId:
            (effectiveUser as any)?.roleId ||
            (effectiveUser as any)?.role_id ||
            pbAuthRecord?.role_id ||
            null,
          roleTitle:
            (effectiveUser as any)?.roleTitle ||
            (effectiveUser as any)?.role_title ||
            pbAuthRecord?.role_title ||
            (effectiveUser as any)?.title ||
            pbAuthRecord?.title ||
            null,
          jobTitle:
            (effectiveUser as any)?.jobTitle ||
            (effectiveUser as any)?.job_title ||
            pbAuthRecord?.job_title ||
            null,
          isSuperAdmin: Boolean(isSuperAdmin || pbAuthRecord?.is_super_admin),
        },
        availableUsers
      ),
    [effectiveUser, pbAuthRecord, isSuperAdmin, availableUsers]
  );
  const isCashApprover = Boolean(
    isSuperAdmin ||
      isManagingPartner ||
      isPilotTesterUser(effectiveUser) ||
      isPartnerOrSuperadmin ||
      canApproveCashRequisitions(effectiveUser) ||
      hasRequisitionParityAccess
  );
  const currentRequisitionActor = useMemo(
    () => ({
      id: effectiveUser?.id || pbAuthRecord?.id || null,
      userId: (effectiveUser as any)?.userId || effectiveUser?.id || pbAuthRecord?.id || null,
      employeeId:
        (effectiveUser as any)?.employeeId ||
        (effectiveUser as any)?.employee_id ||
        pbAuthRecord?.employee_id ||
        null,
      email: effectiveUser?.email || pbAuthRecord?.email || null,
      name: effectiveUser?.name || pbAuthRecord?.name || pbAuthRecord?.full_name || null,
      role: effectiveUser?.role || pbAuthRecord?.role || null,
      roleId:
        (effectiveUser as any)?.roleId ||
        (effectiveUser as any)?.role_id ||
        pbAuthRecord?.role_id ||
        null,
      roleTitle:
        (effectiveUser as any)?.roleTitle ||
        resolveRoleDisplayTitle(
          effectiveUser?.role,
          (effectiveUser as any)?.roleTitle,
          (effectiveUser as any)?.roleId
        ) ||
        null,
      isSuperAdmin: Boolean(isSuperAdmin || pbAuthRecord?.is_super_admin),
      isApproverRole: isCashApprover,
      directoryUsers: availableUsers,
    }),
    [effectiveUser, pbAuthRecord, isSuperAdmin, isCashApprover, availableUsers]
  );
  const hasRequisitionApprovalItems = useMemo(
    () =>
      cashRequisitions.some((r) =>
        isUserInRequisitionApprovalProcess(r, currentRequisitionActor)
      ),
    [cashRequisitions, currentRequisitionActor]
  );
  const hasNativeApprovalsAccess = canAccessApprovalsNav(effectiveUser);
  const canAccessApprovals = hasNativeApprovalsAccess || isCashApprover || hasRequisitionApprovalItems;
  const canAccessRestrictedWorkflow = canAccessRestrictedWorkflowNav(effectiveUser);
  const canAccessCashRequisitions =
    canAccessCashRequisitionsNav(effectiveUser) || hasRequisitionParityAccess;

  const pendingCashRequisitionsCount = useMemo(
    () =>
      cashRequisitions.filter(
        (r) =>
          resolveRequisitionItemStatus(r) === 'Pending Approval' &&
          isRequisitionAssignedToApprover(r, currentRequisitionActor)
      ).length,
    [cashRequisitions, currentRequisitionActor]
  );

  const generalPendingApprovalsCount = useMemo(
    () => (hasNativeApprovalsAccess ? approvals.filter((a) => a.status === 'Pending').length : 0),
    [approvals, hasNativeApprovalsAccess]
  );

  const pendingApprovalsCount =
    generalPendingApprovalsCount + pendingCashRequisitionsCount + pendingLeaveApprovalsCount;

  const leaveActorRef = useRef<any>(null);
  leaveActorRef.current = {
    id: effectiveUser?.id,
    userId: effectiveUser?.id,
    employeeId: (effectiveUser as any)?.employeeId || (effectiveUser as any)?.employee_id,
    email: effectiveUser?.email,
    name: effectiveUser?.name,
    branchId: effectiveUser?.branchId,
    branchName: effectiveUser?.branchName,
    isSuperAdmin,
    isAdminFinanceAssistant: isAdminFinanceAssistantUser(effectiveUser),
    isLevel1Approver: Boolean(
      (effectiveUser as any)?.isLevel1Approver || (effectiveUser as any)?.is_level1_approver
    ),
    isLevel2Approver: Boolean(
      (effectiveUser as any)?.isLevel2Approver || (effectiveUser as any)?.is_level2_approver
    ),
    isFinalApprover: Boolean(
      (effectiveUser as any)?.isFinalApprover || (effectiveUser as any)?.is_final_approver
    ),
    isBranchAdmin: Boolean(
      (effectiveUser as any)?.isBranchAdmin || (effectiveUser as any)?.is_branch_admin
    ),
  };

  useEffect(() => {
    if (!isAuthenticated || !hasNativeApprovalsAccess) {
      setPendingLeaveApprovalsCount(0);
      return;
    }
    let active = true;
    const syncLeaveCount = async (force: boolean = false) => {
      try {
        const leaves = await loadAllLeaveRequestsMerged(force);
        if (!active) return;
        setPendingLeaveApprovalsCount(
          countPendingLeaveApprovalsForActor(
            leaves,
            leaveActorRef.current || {},
            hasNativeApprovalsAccess
          )
        );
      } catch {
        // ignore temporary leave count fetch issues
      }
    };
    void syncLeaveCount(false);
    const onUpdated = () => void syncLeaveCount(true);
    const onFocus = () => void syncLeaveCount(true);
    window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onUpdated);
    window.addEventListener(LEAVE_STATUS_CHANGED_EVENT, onUpdated);
    window.addEventListener('focus', onFocus);
    const interval = window.setInterval(() => void syncLeaveCount(true), 35000);
    return () => {
      active = false;
      window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onUpdated);
      window.removeEventListener(LEAVE_STATUS_CHANGED_EVENT, onUpdated);
      window.removeEventListener('focus', onFocus);
      window.clearInterval(interval);
    };
  }, [
    isAuthenticated,
    hasNativeApprovalsAccess,
    effectiveUser?.id,
    effectiveUser?.email,
    effectiveUser?.branchId,
    isSuperAdmin,
  ]);

  // Record active authenticated session metadata (deduplicated per browser session)
  useEffect(() => {
    if (!isAuthenticated || !effectiveUser?.id) return;
    void recordCurrentUserSession(effectiveUser);
  }, [isAuthenticated, effectiveUser?.id, effectiveUser?.email]);

  const availableUsersRef = useRef(availableUsers);
  availableUsersRef.current = availableUsers;

  const availableUsersBirthdaySignature = useMemo(
    () =>
      (availableUsers || [])
        .map((u: any) =>
          [
            u?.id || '',
            u?.employeeId || u?.employee_id || '',
            u?.email || '',
            u?.dateOfBirth || u?.date_of_birth || u?.dob || u?.birthday || '',
          ].join(':')
        )
        .join('|'),
    [availableUsers]
  );

  const effectiveUserDob = String(
    (effectiveUser as any)?.dateOfBirth ||
      (effectiveUser as any)?.date_of_birth ||
      (effectiveUser as any)?.dob ||
      (effectiveUser as any)?.birthday ||
      ''
  );
  const effectiveUserEmployeeId = String(
    (effectiveUser as any)?.employeeId || (effectiveUser as any)?.employee_id || ''
  );
  const isBlockedByFirstLoginGate = Boolean(
    effectiveUser?.mustChangePassword || currentUser.mustChangePassword
  );

  // System-wide 3-day staff birthday alert toasts & celebrant popup (powered by monthly cache + user/directory state)
  useEffect(() => {
    if (!isAuthenticated) {
      clearPendingBirthdayCelebrantPopup();
      return;
    }
    if (isPasswordRecovery || isBlockedByFirstLoginGate || !effectiveUser?.id) return;

    const runCheck = () => {
      void checkAndTriggerUpcomingBirthdayToasts({
        currentUser: effectiveUser,
        availableUsers: availableUsersRef.current,
      });
    };

    runCheck();

    if (typeof window !== 'undefined') {
      window.addEventListener(STAFF_BIRTHDAYS_UPDATED_EVENT, runCheck);
      window.addEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, runCheck);
      return () => {
        window.removeEventListener(STAFF_BIRTHDAYS_UPDATED_EVENT, runCheck);
        window.removeEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, runCheck);
      };
    }
    return undefined;
  }, [
    isAuthenticated,
    isPasswordRecovery,
    isBlockedByFirstLoginGate,
    effectiveUser?.id,
    effectiveUser?.email,
    effectiveUser?.name,
    effectiveUser?.role,
    effectiveUser?.roleTitle,
    effectiveUserDob,
    effectiveUserEmployeeId,
    availableUsersBirthdaySignature,
  ]);
  const effectiveUserName = effectiveUser?.name || 'Managing Partner';
  const effectiveUserRole = resolveRoleDisplayTitle(
    effectiveUser?.role,
    effectiveUser?.roleTitle,
    effectiveUser?.roleId
  );
  const effectiveBranchName = effectiveUser?.branchName || 'Kampala Central (Head Office)';

  const handleCreateCashRequisition = useCallback(
    async (input: CreateCashRequisitionInput): Promise<CashRequisitionItem | null> => {
      const enrichedInput: CreateCashRequisitionInput = {
        ...input,
        branchId: input.branchId || effectiveUser?.branchId || (effectiveUser as any)?.branch_id || undefined,
        branchName: input.branchName || input.branch || effectiveBranchName,
        requesterId: input.requesterId || effectiveUser?.id || effectiveUser?.employeeId || undefined,
        requesterEmail: input.requesterEmail || effectiveUser?.email || undefined,
      };

      const pbRes = await createRequisitionInPocketBase(enrichedInput, cashRequisitions);
      if (!pbRes.ok || !pbRes.requisition) {
        showCleanMessage(
          pbRes.error || 'Failed to submit requisition.',
          'warning'
        );
        return null;
      }

      const created = pbRes.requisition;
      const subNotif = buildSubmissionRequisitionNotification(created);
      setCashRequisitions((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setCashNotifications((prev) => [subNotif, ...prev.filter((n) => n.id !== subNotif.id)]);
      showCleanMessage(
        `MK eRequisition ${created.referenceCode} submitted (${formatRequisitionMoney(
          created.totalAmount,
          'UGX'
        )}).`,
        'success'
      );
      return created;
    },
    [
      cashRequisitions,
      effectiveBranchName,
      effectiveUser?.branchId,
      effectiveUser?.employeeId,
      effectiveUser?.id,
      effectiveUser?.email,
    ]
  );

  const handleDecideCashRequisition = useCallback(
    async (req: CashRequisitionItem, action: ApprovalActionType, reason: string) => {
      const currentStatus = resolveRequisitionItemStatus(req);
      if (currentStatus !== 'Pending Approval') {
        showCleanMessage(
          currentStatus === 'Approved'
            ? 'Approved requisitions cannot be withdrawn, edited, or deleted. Only pending requests can be withdrawn.'
            : 'Only pending requisitions can be updated or withdrawn.',
          'warning'
        );
        return null;
      }

      const cleanReason = reason.trim();
      const normalizedAction: 'Approved' | 'Declined' | 'Canceled' =
        action === 'Approved'
          ? 'Approved'
          : action === 'Canceled'
          ? 'Canceled'
          : 'Declined';

      if (normalizedAction === 'Declined' && !cleanReason) {
        showCleanMessage('Decline reason is required.', 'warning');
        return null;
      }

      const pbRes = await updateRequisitionStatusInPocketBase(
        req,
        normalizedAction,
        cleanReason,
        effectiveUserName,
        effectiveUserRole
      );

      if (!pbRes.ok || !pbRes.requisition) {
        showCleanMessage(
          pbRes.error || `Failed to update ${req.referenceCode}.`,
          'warning'
        );
        return null;
      }

      const notification = applyRequisitionDecision(
        req,
        normalizedAction,
        effectiveUserName,
        effectiveUserRole,
        cleanReason,
        {
          id: currentRequisitionActor.id,
          employeeId: currentRequisitionActor.employeeId,
          email: currentRequisitionActor.email,
        }
      ).notification;

      const updated = pbRes.requisition;
      setCashRequisitions((prev) =>
        prev.map((item) => (item.id === req.id ? updated : item))
      );
      setCashNotifications((prev) => [notification, ...prev]);
      showCleanMessage(
        normalizedAction === 'Canceled'
          ? `${req.referenceCode} withdrawn.`
          : `${req.referenceCode} marked as ${normalizedAction}.`,
        normalizedAction === 'Approved' ? 'success' : 'warning'
      );
      return { updated, notification };
    },
    [effectiveUserName, effectiveUserRole, currentRequisitionActor]
  );

  const handleMarkAllCashNotificationsRead = useCallback(() => {
    setCashNotifications((prev) =>
      prev.map((n) =>
        isRequisitionNotificationForUser(n, {
          ...currentRequisitionActor,
          includeRequesterOnSubmission: true,
        })
          ? { ...n, unread: false }
          : n
      )
    );
  }, [currentRequisitionActor]);

  const handleMarkCashNotificationRead = useCallback((id: string) => {
    setCashNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, unread: false } : n))
    );
  }, []);

  // If password recovery link was opened, display the UpdatePasswordPage component
  if (isPasswordRecovery) {
    return (
      <UpdatePasswordPage
        onPasswordUpdated={() => setIsPasswordRecovery(false)}
        onCancel={() => setIsPasswordRecovery(false)}
      />
    );
  }

  // If user is not authenticated, display firm-branded secure portal login screen
  if (!isAuthenticated) {
    return <LoginScreen />;
  }

  // Block dashboard entry until first-login password setup completes
  const mustForceFirstLoginPasswordChange = Boolean(
    isAuthenticated && (effectiveUser?.mustChangePassword || currentUser.mustChangePassword)
  );
  if (mustForceFirstLoginPasswordChange) {
    return (
      <>
        <FirstLoginPasswordModal
          isOpen={true}
          enforced={true}
          onClose={() => {
            setIsFirstLoginModalOpen(false);
            if (
              isAdminFinanceAssistantUser(effectiveUser) ||
              isOnlyFinanceAssistant ||
              (canOpenHr && !isSuperAdmin && !isManagingPartner)
            ) {
              navigateToRoute('hr', { branchId: 'all' });
            }
          }}
        />
        <NotificationToast />
      </>
    );
  }

  const renderStaffDashboard = () => (
    <StaffDashboard
      currentUser={effectiveUser}
      hideTopHeader={true}
      searchQuery={globalSearchQuery}
      onSearchChange={setGlobalSearchQuery}
      pendingApprovalsCount={pendingApprovalsCount}
      hasAssignedApprovals={hasRequisitionApprovalItems}
      onOpenNewCase={
        userPermissions.canCreateCases && !isManagingPartner
          ? () => setIsNewCaseModalOpen(true)
          : undefined
      }
      onOpenApprovals={() => {
        if (canAccessApprovals) setActiveTab('approvals');
      }}
      onOpenCashRequisitions={() => {
        if (canAccessCashRequisitions) {
          setActiveTab('cash_requisitions');
        } else if (canOpenHr) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('mk_open_hr_subtab', { detail: 'erequisition' })
            );
          }
          setActiveTab('hr');
        }
      }}
      onCreateCashRequisition={handleCreateCashRequisition}
      onOpenDocuments={() => {
        if (isSuperAdmin || isManagingPartner) setActiveTab('documents');
      }}
      onOpenCases={() => setActiveTab('catalogue')}
      onOpenWorkload={() => {
        if (canAccessRestrictedWorkflow) setActiveTab('legal_team');
      }}
      onOpenHearings={() => setActiveTab('causelist')}
      onOpenHrModule={() => {
        if (canOpenHr) setActiveTab('hr');
      }}
    />
  );

  return (
    <>
      <DashboardLayout
        currentUser={effectiveUser}
        searchQuery={globalSearchQuery}
        onSearchChange={setGlobalSearchQuery}
        approvalsBadgeCount={pendingApprovalsCount}
        cashRequisitionsBadgeCount={pendingCashRequisitionsCount}
        messengerBadgeCount={unreadMessagesCount}
        cashRequisitions={cashRequisitions}
        decisionNotifications={cashNotifications}
        onMarkAllDecisionNotificationsRead={handleMarkAllCashNotificationsRead}
        onMarkDecisionNotificationRead={handleMarkCashNotificationRead}
      >
        <ModuleErrorBoundary
          resetKey={activeTab}
          onReturnDashboard={() => setActiveTab('dashboard')}
        >
          <Suspense fallback={<ModuleLoadingFallback />}>
            {activeTab === 'dashboard' && renderStaffDashboard()}
            {activeTab === 'my_workspace' && (
              <MyWorkspaceView
                approvals={unifiedApprovalsForStaff}
                requisitions={cashRequisitions}
                onRefreshRequisitions={refreshCashRequisitions}
                onCreateRequisition={handleCreateCashRequisition}
                onDecideRequisition={handleDecideCashRequisition}
                onWithdrawRequisition={(req, reason) =>
                  handleDecideCashRequisition(req, 'Canceled', reason || 'Withdrawn by requester.')
                }
              />
            )}
            {activeTab === 'catalogue' &&
              (isOnlyFinanceAssistant ? renderStaffDashboard() : <CaseList />)}
            {activeTab === 'clients' &&
              (isOnlyFinanceAssistant ? renderStaffDashboard() : <ClientsDirectory />)}
            {activeTab === 'causelist' &&
              (isOnlyFinanceAssistant ? renderStaffDashboard() : <CauseListDiary />)}
            {activeTab === 'debt_recovery' && <DebtRecoveryPlaceholder />}
            {activeTab === 'mortgages' && (
              <div className="w-full min-w-0 h-full min-h-[500px]">
                <MortgagesModule />
              </div>
            )}
            {activeTab === 'branches' && <BranchesDirectory />}
            {activeTab === 'legal_team' &&
              (canAccessRestrictedWorkflow ? (
                <LegalTeamDashboard
                  searchQuery={globalSearchQuery}
                  approvals={unifiedApprovalsForStaff}
                  requisitions={cashRequisitions}
                  onDecideApproval={handleApprovalDecision}
                />
              ) : (
                renderStaffDashboard()
              ))}
            {activeTab === 'approvals' &&
              (canAccessApprovals ? (
                <ApprovalsQueueView
                  approvals={approvals}
                  onDecide={handleApprovalDecision}
                  cashRequisitions={cashRequisitions}
                  cashNotifications={cashNotifications}
                  onRefreshRequisitions={refreshCashRequisitions}
                  onCreateCashRequisition={handleCreateCashRequisition}
                  onDecideCashRequisition={handleDecideCashRequisition}
                  onMarkAllCashNotificationsRead={handleMarkAllCashNotificationsRead}
                  onMarkCashNotificationRead={handleMarkCashNotificationRead}
                  currentUserName={effectiveUserName}
                  currentUserRole={effectiveUserRole}
                  currentUserId={
                    effectiveUser?.id || pbAuthRecord?.id || effectiveUser?.employeeId || undefined
                  }
                  currentUserEmployeeId={
                    (effectiveUser as any)?.employeeId ||
                    (effectiveUser as any)?.employee_id ||
                    pbAuthRecord?.employee_id ||
                    undefined
                  }
                  currentUserEmail={effectiveUser?.email || pbAuthRecord?.email}
                  activeBranchId={effectiveUser?.branchId || undefined}
                  activeBranch={effectiveBranchName}
                  directoryUsers={availableUsers}
                  isApprover={isCashApprover || hasNativeApprovalsAccess}
                  currentUser={effectiveUser}
                  searchQuery={globalSearchQuery}
                />
              ) : (
                renderStaffDashboard()
              ))}
            {activeTab === 'cash_requisitions' &&
              (canAccessCashRequisitions ? (
                <CashRequisitionModule
                  currentUserName={effectiveUserName}
                  currentUserRole={effectiveUserRole}
                  currentUserRawRole={effectiveUser?.role || pbAuthRecord?.role || undefined}
                  currentUserRoleId={
                    (effectiveUser as any)?.roleId ||
                    (effectiveUser as any)?.role_id ||
                    pbAuthRecord?.role_id ||
                    undefined
                  }
                  currentUserId={
                    effectiveUser?.id || pbAuthRecord?.id || effectiveUser?.employeeId || undefined
                  }
                  currentUserEmployeeId={
                    (effectiveUser as any)?.employeeId ||
                    (effectiveUser as any)?.employee_id ||
                    pbAuthRecord?.employee_id ||
                    undefined
                  }
                  currentUserEmail={effectiveUser?.email || pbAuthRecord?.email}
                  activeBranchId={effectiveUser?.branchId || undefined}
                  activeBranch={effectiveBranchName}
                  directoryUsers={availableUsers}
                  standardItems={systemSettings?.requisitionSettings?.standardItems}
                  isApprover={isCashApprover}
                  searchQuery={globalSearchQuery}
                  requisitions={cashRequisitions}
                  notifications={cashNotifications}
                  onRefreshRequisitions={refreshCashRequisitions}
                  onCreateRequisition={handleCreateCashRequisition}
                  onApplyDecision={handleDecideCashRequisition}
                  onMarkAllNotificationsRead={handleMarkAllCashNotificationsRead}
                  onMarkNotificationRead={handleMarkCashNotificationRead}
                />
              ) : (
                renderStaffDashboard()
              ))}
            {activeTab === 'messenger' && (
              <TeamMessengerView
                unreadCount={unreadMessagesCount}
                onMarkAllRead={() => setUnreadMessagesCount(0)}
              />
            )}
            {activeTab === 'mail' && (isStrictSuper ? <MailWorkspace /> : renderStaffDashboard())}
            {activeTab === 'announcements' && <AnnouncementsHub searchQuery={globalSearchQuery} />}
            {activeTab === 'audit_trail' &&
              (canAccessRestrictedWorkflow ? <AuditTrailSecurityView /> : renderStaffDashboard())}
            {activeTab === 'synchub' && (isAdmin ? <BranchSyncHub /> : renderStaffDashboard())}
            {activeTab === 'conflicts' && (isPartnerOrSuperadmin ? <ConflictChecker /> : renderStaffDashboard())}
            {activeTab === 'documents' &&
              (isSuperAdmin || isManagingPartner ? <DocumentRepository /> : renderStaffDashboard())}
            {activeTab === 'analytics' && (isPartnerOrSuperadmin ? <LitigationAnalytics /> : renderStaffDashboard())}
            {activeTab === 'hr' &&
              (canOpenHr ? (
                <LockedHrModule
                  currentUser={effectiveUser}
                  requisitions={cashRequisitions}
                  requisitionNotifications={cashNotifications}
                  onRefreshRequisitions={refreshCashRequisitions}
                  onCreateRequisition={handleCreateCashRequisition}
                  onDecideRequisition={handleDecideCashRequisition}
                  onMarkAllRequisitionNotificationsRead={handleMarkAllCashNotificationsRead}
                  onMarkRequisitionNotificationRead={handleMarkCashNotificationRead}
                />
              ) : (
                renderStaffDashboard()
              ))}
            {activeTab === 'roles' && (isStrictSuper ? <AccessRolesManager /> : renderStaffDashboard())}
            {activeTab === 'settings' && (isStrictSuper ? <SystemSettingsManager /> : renderStaffDashboard())}
          </Suspense>
        </ModuleErrorBoundary>
      </DashboardLayout>

      {/* Mobile Bottom Navigation Bar */}
      <MobileBottomNav />

      {/* Interactive Global Modals & Notifications */}
      <NotificationToast />
      <BirthdayCelebrantPopup />
      {selectedCase && (
        <Suspense fallback={null}>
          <CaseDetailModal />
        </Suspense>
      )}
      {isNewCaseModalOpen && (
        <Suspense fallback={null}>
          <NewCaseModal />
        </Suspense>
      )}
      {isImportModalOpen && (
        <Suspense fallback={null}>
          <ImportExcelModal />
        </Suspense>
      )}
      {printableCauseDate && (
        <Suspense fallback={null}>
          <PrintableCauseSheet />
        </Suspense>
      )}
      {isAdmin && isCpanelMigrationModalOpen && (
        <Suspense fallback={null}>
          <CpanelMigrationModal
            isOpen={isCpanelMigrationModalOpen}
            onClose={() => setIsCpanelMigrationModalOpen(false)}
          />
        </Suspense>
      )}
      <FirstLoginPasswordModal
        isOpen={isFirstLoginModalOpen}
        onClose={() => setIsFirstLoginModalOpen(false)}
      />
    </>
  );
};

export default function App() {
  return (
    <AppProvider>
      <MainLayout />
    </AppProvider>
  );
}
