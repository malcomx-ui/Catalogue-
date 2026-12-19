import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useApp, NavigationTab } from '../context/AppContext';
import {
  getEffectiveUser,
  isUserAdmin,
  isStrictSuperAdmin,
  hasBuiltInMortgageViewAccess,
} from '../lib/supabase';
import {
  MortgageAccessService,
  MORTGAGE_ACCESS_UPDATED_EVENT,
} from '../services/mortgageAccessService';
import { resolveRoleDisplayTitle } from '../types';
import {
  isSuperAdminUser,
  isManagingPartnerUser,
  canAccessHrManagement,
  canAccessApprovalsNav,
  canAccessRestrictedWorkflowNav,
  canAccessCashRequisitionsNav,
  canApproveCashRequisitions,
  isAdminFinanceAssistantUser,
  isFinanceAssistantUser,
  ADMIN_FINANCE_LEAVE_UPDATED_EVENT,
  syncAdminFinanceLeaveStatusFromPocketBase,
} from '../lib/hrSupabase';
import {
  hasRequisitionSuperAdminParityAccess,
  isUserInRequisitionApprovalProcess,
  synthesizePendingRequisitionNotifications,
  type CashRequisitionItem,
  type RequisitionNotification,
} from '../lib/cashRequisitionStore';
import {
  evaluateNotificationRules,
  getAlertReadStorageKey,
  loadReadAlertIds,
  persistReadAlertIds,
  type UnifiedNotificationItem,
} from '../utils/notificationRules';
import { dedupeBranches } from '../utils/globalSearch';
import {
  fetchAnnouncementsFromSupabase,
  loadLocalAnnouncements,
  subscribeToAnnouncements,
  type FirmAnnouncement,
} from '../lib/announcementsStore';
import {
  buildApproverAndRequesterLeaveNotifications,
  emitLeaveWorkflowUpdated,
  fetchLiveLeaveRequests,
  LEAVE_STATUS_CHANGED_EVENT,
  LEAVE_WORKFLOW_UPDATED_EVENT,
  loadLeaveNotifications,
  loadUnifiedStaffDirectorySafe,
  markAllLeaveNotificationsRead,
  markLeaveNotificationRead,
  mergeLeaveNotificationsWithSynced,
  normalizeLeaveRecord,
  syncStartedLeaveNotifications,
  type LeaveNotificationItem,
} from '../lib/leaveWorkflow';
import { invalidatePbCache, pb, safePbGetFullList } from '../lib/pocketbase';
import { getVisibleBanksForUser } from '../services/mortgageService';
import { LeaveReviewModal } from './leave/LeaveReviewModal';
import {
  LayoutGrid,
  Briefcase,
  FilePlus2,
  FolderLock,
  ClipboardCheck,
  MessageSquare,
  Megaphone,
  Landmark,
  Users,
  Calendar,
  Building2,
  ShieldCheck,
  UserCog,
  Search,
  Menu,
  X,
  LogOut,
  Scale,
  Sliders,
  Banknote,
  Bell,
  ChevronDown,
  Check,
  ArrowRight,
  Clock,
  UserCircle2,
  Mail,
} from 'lucide-react';

export interface DashboardLayoutProps {
  currentUser?: any;
  searchQuery?: string;
  onSearchChange?: (q: string) => void;
  approvalsBadgeCount?: number;
  cashRequisitionsBadgeCount?: number;
  messengerBadgeCount?: number;
  cashRequisitions?: CashRequisitionItem[];
  decisionNotifications?: RequisitionNotification[];
  onMarkAllDecisionNotificationsRead?: () => void;
  onMarkDecisionNotificationRead?: (id: string) => void;
  children?: React.ReactNode;
}

interface SidebarNavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  tab?: NavigationTab;
  badge?: number;
  action?: () => void;
}

interface SidebarNavGroup {
  id: string;
  label: string;
  items: SidebarNavItem[];
}

const VIEW_TITLES: Record<NavigationTab, string> = {
  dashboard: 'Firm Workspace',
  my_workspace: 'My Workspace',
  catalogue: 'Cases & Matters',
  clients: 'Clients Directory',
  causelist: 'Calendar & Deadlines',
  documents: 'Documents & Custody',
  mortgages: 'Mortgages & Securities',
  debt_recovery: 'Debt Recovery',
  cash_requisitions: 'Cash Requisitions',
  approvals: 'Approvals Queue',
  messenger: 'Team Messenger',
  mail: 'Firm Mail',
  announcements: 'Firm Announcements',
  legal_team: 'Staff & Workflow',
  branches: 'Firm Branches',
  audit_trail: 'Audit Trail & Security',
  synchub: 'Branch Sync Hub',
  conflicts: 'Conflict Checker',
  analytics: 'Litigation Analytics',
  hr: 'HR Management',
  roles: 'Access Roles',
  settings: 'System Settings',
};

function getUserInitials(name?: string | null): string {
  const parts = String(name || 'MK')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return (parts[0] || 'MK').slice(0, 2).toUpperCase();
}

const HeaderLiveClock: React.FC = React.memo(() => {
  const [currentDateTime, setCurrentDateTime] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setCurrentDateTime(new Date());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const formattedDate = useMemo(
    () =>
      currentDateTime.toLocaleDateString('en-GB', {
        weekday: 'short',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      }),
    [currentDateTime]
  );

  const formattedTime24 = useMemo(
    () =>
      currentDateTime.toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }),
    [currentDateTime]
  );

  return (
    <div
      className="hidden md:flex items-center gap-2.5 h-9 px-3 rounded-lg bg-[#F5F6F7] dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742] shrink-0 tabular-nums"
      aria-label={`Current date and time: ${formattedDate}, ${formattedTime24}`}
    >
      <div className="flex items-center gap-1.5">
        <Calendar className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
        <span className="text-xs font-medium text-[#1D2D3E] dark:text-slate-200 whitespace-nowrap tabular-nums">
          {formattedDate}
        </span>
      </div>
      <span aria-hidden="true" className="h-3.5 w-px bg-[#D9DFE6] dark:bg-slate-700 shrink-0" />
      <div className="flex items-center gap-1.5">
        <Clock className="w-3.5 h-3.5 text-[#556B82] dark:text-[#4DB1FF] shrink-0" />
        <span className="font-mono text-xs font-semibold text-[#0057D2] dark:text-[#4DB1FF] tracking-tight whitespace-nowrap tabular-nums">
          {formattedTime24}
        </span>
      </div>
    </div>
  );
});

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({
  currentUser: propUser,
  searchQuery = '',
  onSearchChange,
  approvalsBadgeCount = 0,
  cashRequisitionsBadgeCount = 0,
  messengerBadgeCount = 0,
  cashRequisitions = [],
  decisionNotifications = [],
  onMarkAllDecisionNotificationsRead,
  onMarkDecisionNotificationRead,
  children,
}) => {
  const {
    activeTab,
    setActiveTab,
    selectedMortgageBank,
    openMortgageBank,
    setIsNewCaseModalOpen,
    branches,
    selectedBranchFilter,
    setSelectedBranchFilter,
    currentUser: ctxUser,
    availableUsers,
    cases,
    hearings,
    systemSettings,
    userPermissions,
    isMobileMenuOpen,
    setIsMobileMenuOpen,
    logout,
  } = useApp();

  const [adminFinanceLeaveTick, setAdminFinanceLeaveTick] = useState(0);

  useEffect(() => {
    const onUpdated = () => setAdminFinanceLeaveTick((v) => v + 1);
    const onLeaveWorkflow = () => {
      void syncAdminFinanceLeaveStatusFromPocketBase().then(() => {
        setAdminFinanceLeaveTick((v) => v + 1);
      });
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(ADMIN_FINANCE_LEAVE_UPDATED_EVENT, onUpdated);
      window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onLeaveWorkflow);
      return () => {
        window.removeEventListener(ADMIN_FINANCE_LEAVE_UPDATED_EVENT, onUpdated);
        window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onLeaveWorkflow);
      };
    }
    return undefined;
  }, []);

  const effectiveUser = useMemo(() => getEffectiveUser(propUser || ctxUser), [propUser, ctxUser]);
  const isSuperAdmin = isSuperAdminUser(effectiveUser);
  const isStrictSuper = isStrictSuperAdmin(effectiveUser);
  const isManagingPartner = isManagingPartnerUser(effectiveUser);
  const isOnlyFinanceAssistant = isFinanceAssistantUser(effectiveUser);
  const canAccessHr = useMemo(() => {
    void adminFinanceLeaveTick;
    return canAccessHrManagement(effectiveUser);
  }, [effectiveUser, adminFinanceLeaveTick]);
  const isAdmin = isUserAdmin(effectiveUser);
  const pbAuthRecord = (pb?.authStore?.record as Record<string, any> | null) || null;
  const hasRequisitionParityAccess = useMemo(
    () =>
      hasRequisitionSuperAdminParityAccess(
        {
          id: effectiveUser?.id || pbAuthRecord?.id || null,
          userId:
            (effectiveUser as any)?.userId || effectiveUser?.id || pbAuthRecord?.id || null,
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
  const canApproveRequisitions = Boolean(
    isSuperAdmin ||
      isManagingPartner ||
      canApproveCashRequisitions(effectiveUser) ||
      hasRequisitionParityAccess
  );
  const hasRequisitionApprovalItems = useMemo(
    () =>
      cashRequisitions.some((r) =>
        isUserInRequisitionApprovalProcess(r, {
          id: effectiveUser?.id || pbAuthRecord?.id || null,
          userId:
            (effectiveUser as any)?.userId || effectiveUser?.id || pbAuthRecord?.id || null,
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
            resolveRoleDisplayTitle(
              effectiveUser?.role,
              (effectiveUser as any)?.roleTitle,
              (effectiveUser as any)?.roleId
            ) ||
            (effectiveUser as any)?.title ||
            null,
          isSuperAdmin: Boolean(isSuperAdmin || pbAuthRecord?.is_super_admin),
          isApproverRole: canApproveRequisitions,
          directoryUsers: availableUsers,
        })
      ),
    [cashRequisitions, effectiveUser, pbAuthRecord, isSuperAdmin, canApproveRequisitions, availableUsers]
  );
  const canAccessApprovals =
    canAccessApprovalsNav(effectiveUser) || canApproveRequisitions || hasRequisitionApprovalItems;
  const isSidebarApprover = useMemo(() => {
    if (!effectiveUser) return false;
    if (
      isSuperAdmin ||
      isManagingPartner ||
      hasRequisitionParityAccess ||
      canAccessApprovalsNav(effectiveUser) ||
      isAdminFinanceAssistantUser(effectiveUser) ||
      isFinanceAssistantUser(effectiveUser)
    ) {
      return true;
    }
    const u = effectiveUser as any;
    if (
      Boolean(
        u.canApproveLeave ||
          u.can_approve_leave ||
          u.isLevel1Approver ||
          u.is_level1_approver ||
          u.isLevel2Approver ||
          u.is_level2_approver ||
          u.isFinalApprover ||
          u.is_final_approver ||
          u.isBranchAdmin ||
          u.is_branch_admin ||
          pbAuthRecord?.can_approve_leave ||
          pbAuthRecord?.is_level1_approver ||
          pbAuthRecord?.is_level2_approver ||
          pbAuthRecord?.is_final_approver ||
          pbAuthRecord?.is_branch_admin
      )
    ) {
      return true;
    }
    const normalizedRole = String(effectiveUser.role || '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    const normalizedRoleId = String(u.roleId || u.role_id || pbAuthRecord?.role_id || '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    return Boolean(
      normalizedRole === 'partner' ||
        normalizedRole === 'managing_partner' ||
        normalizedRole === 'team_lead' ||
        normalizedRole === 'branch_admin' ||
        normalizedRole === 'approver' ||
        normalizedRoleId === 'role_partner' ||
        normalizedRoleId === 'role_managing_partner' ||
        normalizedRoleId === 'role_team_lead' ||
        normalizedRoleId === 'branch_admin' ||
        normalizedRoleId === 'role_approver'
    );
  }, [
    effectiveUser,
    pbAuthRecord,
    isSuperAdmin,
    isManagingPartner,
    hasRequisitionParityAccess,
  ]);
  const canAccessRestrictedWorkflow = canAccessRestrictedWorkflowNav(effectiveUser);
  const canAccessCashRequisitions =
    canAccessCashRequisitionsNav(effectiveUser) || hasRequisitionParityAccess;

  const mobileDrawerOpen = isMobileMenuOpen;
  const setMobileDrawerOpen = setIsMobileMenuOpen;
  const [hasMortgageViewAccess, setHasMortgageViewAccess] = useState<boolean>(() =>
    hasBuiltInMortgageViewAccess(effectiveUser)
  );
  const [grantedMortgageBanks, setGrantedMortgageBanks] = useState<string[]>([]);
  const visibleMortgageBanks = useMemo(() => {
    if (hasBuiltInMortgageViewAccess(effectiveUser)) {
      return getVisibleBanksForUser(effectiveUser);
    }
    return grantedMortgageBanks;
  }, [effectiveUser, grantedMortgageBanks]);
  useEffect(() => {
    let active = true;
    const builtIn = hasBuiltInMortgageViewAccess(effectiveUser);
    setHasMortgageViewAccess(builtIn);
    if (builtIn) {
      setGrantedMortgageBanks([]);
    }
    if (!builtIn && effectiveUser) {
      void MortgageAccessService.checkMyAccess(effectiveUser).then((res) => {
        if (active) {
          setHasMortgageViewAccess(res.hasViewAccess);
          setGrantedMortgageBanks(res.hasViewAccess ? res.approvedBanks || [] : []);
        }
      });
    }
    const onUpdated = () => {
      if (hasBuiltInMortgageViewAccess(effectiveUser)) {
        if (active) {
          setHasMortgageViewAccess(true);
          setGrantedMortgageBanks([]);
        }
        return;
      }
      void MortgageAccessService.checkMyAccess(effectiveUser, true).then((res) => {
        if (active) {
          setHasMortgageViewAccess(res.hasViewAccess);
          setGrantedMortgageBanks(res.hasViewAccess ? res.approvedBanks || [] : []);
        }
      });
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(MORTGAGE_ACCESS_UPDATED_EVENT, onUpdated);
    }
    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener(MORTGAGE_ACCESS_UPDATED_EVENT, onUpdated);
      }
    };
  }, [effectiveUser]);

  const [isMortgagesMenuOpen, setIsMortgagesMenuOpen] = useState<boolean>(
    activeTab === 'mortgages'
  );
  useEffect(() => {
    if (activeTab === 'mortgages' && hasMortgageViewAccess) {
      setIsMortgagesMenuOpen(true);
    } else if (!hasMortgageViewAccess) {
      setIsMortgagesMenuOpen(false);
    }
  }, [activeTab, hasMortgageViewAccess]);
  const [logoErrorStep, setLogoErrorStep] = useState(0);
  const [notifPopoverOpen, setNotifPopoverOpen] = useState(false);
  const [activeReviewLeaveId, setActiveReviewLeaveId] = useState<string | null>(null);
  const [leaveNotifications, setLeaveNotifications] = useState<LeaveNotificationItem[]>(() =>
    loadLeaveNotifications()
  );
  const notifRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Keyboard shortcut: press '/' anywhere (outside inputs) to focus Global Search, 'Esc' to clear
  useEffect(() => {
    const handleGlobalSearchKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isEditing =
        tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;

      if (e.key === '/' && !isEditing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape' && document.activeElement === searchInputRef.current) {
        if (searchQuery) {
          onSearchChange?.('');
        }
        searchInputRef.current?.blur();
      }
    };
    document.addEventListener('keydown', handleGlobalSearchKey);
    return () => document.removeEventListener('keydown', handleGlobalSearchKey);
  }, [searchQuery, onSearchChange]);

  const alertReadStorageKey = useMemo(
    () => getAlertReadStorageKey(effectiveUser?.id, effectiveUser?.email),
    [effectiveUser?.id, effectiveUser?.email]
  );

  const [readAlertIds, setReadAlertIds] = useState<string[]>(() =>
    loadReadAlertIds(alertReadStorageKey)
  );

  useEffect(() => {
    setReadAlertIds(loadReadAlertIds(alertReadStorageKey));
  }, [alertReadStorageKey]);

  const [firmAnnouncements, setFirmAnnouncements] = useState<FirmAnnouncement[]>(() =>
    loadLocalAnnouncements()
  );

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeToAnnouncements((next) => {
      if (active) setFirmAnnouncements(next);
    });
    fetchAnnouncementsFromSupabase().then((items) => {
      if (active) setFirmAnnouncements(items);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const currentUserLeaveIdentity = useMemo(
    () => ({
      id: effectiveUser?.id,
      userId: effectiveUser?.id,
      employeeId: (effectiveUser as any)?.employeeId || (effectiveUser as any)?.employee_id,
      email: effectiveUser?.email,
      name: effectiveUser?.name,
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
    }),
    [effectiveUser, isSuperAdmin]
  );

  const refreshLeaveAlerts = React.useCallback(
    async (force: boolean = false) => {
      try {
        const [dir, leaveRes] = await Promise.all([
          loadUnifiedStaffDirectorySafe().catch(() => []),
          fetchLiveLeaveRequests({
            forceRefresh: force,
            pageSize: 200,
          }).catch(() => ({ data: [] as any[], error: true })),
        ]);

        const liveLeaves = Array.isArray(leaveRes?.data)
          ? leaveRes.data.map((r: any) => normalizeLeaveRecord(r))
          : [];

        syncStartedLeaveNotifications({
          leaveRequests: liveLeaves.length > 0 ? liveLeaves : undefined,
          staffDirectory: dir,
          configuredHolidays: systemSettings?.publicHolidays,
        });

        const syncedLeaveAlerts = buildApproverAndRequesterLeaveNotifications({
          leaveRequests: liveLeaves,
          currentActor: currentUserLeaveIdentity,
          staffDirectory: dir,
        });
        const mergedAlerts = mergeLeaveNotificationsWithSynced(
          loadLeaveNotifications(),
          syncedLeaveAlerts
        );
        setLeaveNotifications(mergedAlerts);
      } catch {
        setLeaveNotifications(loadLeaveNotifications());
      }
    },
    [currentUserLeaveIdentity, systemSettings?.publicHolidays]
  );

  useEffect(() => {
    void refreshLeaveAlerts(false);

    const onLeaveChanged = () => {
      void refreshLeaveAlerts(true);
    };
    const onWindowFocus = () => {
      void refreshLeaveAlerts(true);
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void refreshLeaveAlerts(true);
      }
    };
    window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onLeaveChanged);
    window.addEventListener(LEAVE_STATUS_CHANGED_EVENT, onLeaveChanged);
    window.addEventListener('focus', onWindowFocus);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    const interval = window.setInterval(() => {
      void refreshLeaveAlerts(true);
    }, 30000);
    return () => {
      window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onLeaveChanged);
      window.removeEventListener(LEAVE_STATUS_CHANGED_EVENT, onLeaveChanged);
      window.removeEventListener('focus', onWindowFocus);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      window.clearInterval(interval);
    };
  }, [refreshLeaveAlerts]);

  const mergedDecisionNotifications = useMemo(
    () => synthesizePendingRequisitionNotifications(cashRequisitions, decisionNotifications),
    [cashRequisitions, decisionNotifications]
  );

  const {
    rules: activeNotificationRules,
    allItems: unifiedNotifications,
    unreadItems: unreadUnifiedNotifications,
    latestUnread: latestUnreadNotification,
  } = useMemo(
    () =>
      evaluateNotificationRules({
        rules: systemSettings?.notificationRules,
        canAccessRestrictedWorkflow,
        canAccessApprovals,
        canAccessCashRequisitions,
        canApproveCashRequisitions: canApproveRequisitions,
        canAccessHr,
        isSuperAdmin,
        selectedBranchFilter,
        userBranchId: effectiveUser?.branchId,
        userBranchName: effectiveUser?.branchName,
        decisionNotifications: mergedDecisionNotifications,
        hearings,
        cases,
        approvalsBadgeCount,
        readAlertIds,
        announcements: firmAnnouncements,
        leaveNotifications,
        currentUserIdentity: currentUserLeaveIdentity,
        directoryUsers: availableUsers,
      }),
    [
      systemSettings?.notificationRules,
      canAccessRestrictedWorkflow,
      canAccessApprovals,
      canAccessCashRequisitions,
      canApproveRequisitions,
      canAccessHr,
      isSuperAdmin,
      selectedBranchFilter,
      effectiveUser?.branchId,
      effectiveUser?.branchName,
      mergedDecisionNotifications,
      hearings,
      cases,
      approvalsBadgeCount,
      readAlertIds,
      firmAnnouncements,
      leaveNotifications,
      currentUserLeaveIdentity,
      availableUsers,
    ]
  );

  const unreadAnnouncementsCount = useMemo(
    () => unreadUnifiedNotifications.filter((item) => item.category === 'announcement').length,
    [unreadUnifiedNotifications]
  );

  const markUnifiedNotificationRead = (item: UnifiedNotificationItem) => {
    if (item.requisitionNotificationId) {
      onMarkDecisionNotificationRead?.(item.requisitionNotificationId);
    }
    if (item.leaveNotificationId) {
      markLeaveNotificationRead(item.leaveNotificationId, currentUserLeaveIdentity);
      setLeaveNotifications((prev) =>
        mergeLeaveNotificationsWithSynced(loadLeaveNotifications(), prev)
      );
    }
    setReadAlertIds((prev) => {
      if (prev.includes(item.id)) return prev;
      const next = [...prev, item.id];
      persistReadAlertIds(alertReadStorageKey, next);
      return next;
    });
  };

  const markAllUnifiedNotificationsRead = () => {
    onMarkAllDecisionNotificationsRead?.();
    const leaveNotifIds = unifiedNotifications
      .map((item) => item.leaveNotificationId)
      .filter((id): id is string => Boolean(id));
    if (leaveNotifIds.length > 0) {
      markAllLeaveNotificationsRead(leaveNotifIds, currentUserLeaveIdentity);
      setLeaveNotifications((prev) =>
        mergeLeaveNotificationsWithSynced(loadLeaveNotifications(), prev)
      );
    }
    const allAlertIds = unifiedNotifications.map((item) => item.id);
    if (allAlertIds.length > 0) {
      setReadAlertIds((prev) => {
        const next = Array.from(new Set([...prev, ...allAlertIds]));
        persistReadAlertIds(alertReadStorageKey, next);
        return next;
      });
    }
  };

  const handleOpenUnifiedNotification = (item: UnifiedNotificationItem) => {
    if (activeNotificationRules.markReadOnOpen) {
      markUnifiedNotificationRead(item);
    }
    if (item.category === 'leave' && item.leaveRequestId) {
      setActiveReviewLeaveId(item.leaveRequestId);
      setNotifPopoverOpen(false);
      return;
    }
    if (item.targetHrSubTab && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('mk_open_hr_subtab', { detail: item.targetHrSubTab })
      );
    }
    setActiveTab(item.targetTab);
    setNotifPopoverOpen(false);
  };

  const bellUnreadCount = unreadUnifiedNotifications.length;

  const getBadgeToneClass = (tone: UnifiedNotificationItem['badgeTone']) => {
    switch (tone) {
      case 'danger':
        return 'bg-[#FFEFEF] dark:bg-rose-950/60 text-[#AA0808] dark:text-rose-300';
      case 'success':
        return 'bg-[#EBF8EE] dark:bg-emerald-950/60 text-[#188918] dark:text-emerald-300';
      case 'warning':
        return 'bg-[#FFF4E5] dark:bg-amber-950/60 text-[#C35500] dark:text-amber-300';
      case 'gold':
        return 'bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0057D2] dark:text-[#4DB1FF]';
      default:
        return 'bg-[#F5F6F7] dark:bg-slate-800 text-[#1D2D3E] dark:text-slate-200';
    }
  };

  const getCategoryLabel = (category: UnifiedNotificationItem['category']) => {
    if (category === 'announcement') return 'Firm Announcement';
    if (category === 'requisition') return 'Cash Requisition';
    if (category === 'approval') return 'Approvals Queue';
    if (category === 'leave') return 'Leave Workflow';
    return 'Court & Deadline';
  };

  useEffect(() => {
    if (!notifPopoverOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifPopoverOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNotifPopoverOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [notifPopoverOpen]);

  const firmLogoSrc =
    logoErrorStep === 0
      ? '/logo.png'
      : logoErrorStep === 1
      ? '/mk_firm_logo.png'
      : logoErrorStep === 2
      ? '/seal.png'
      : null;

  const branchOptions = useMemo(() => {
    if (Array.isArray(branches) && branches.length > 0) {
      return [
        { id: 'all', name: 'All Firm Branches' },
        ...dedupeBranches(branches).map(({ primary }) => ({ id: primary.id, name: primary.name })),
      ];
    }
    return [
      { id: 'all', name: 'All Firm Branches' },
      { id: 'kla-hq', name: 'Kampala Central (Head Office)' },
      { id: 'ftp-reg', name: 'Fort Portal Branch' },
      { id: 'mbr-reg', name: 'Mbarara Branch' },
      { id: 'msk-reg', name: 'Masaka Branch' },
      { id: 'jnj-reg', name: 'Jinja Branch' },
      { id: 'msn-reg', name: 'Masindi Branch' },
      { id: 'glu-reg', name: 'Gulu Branch' },
    ];
  }, [branches]);

  const activeBranchLabel = useMemo(() => {
    const found = branchOptions.find((b) => b.id === (selectedBranchFilter || 'all'));
    if (found) return found.name;
    return effectiveUser?.branchName || 'Kampala Central (Head Office)';
  }, [branchOptions, selectedBranchFilter, effectiveUser?.branchName]);

  const displayedMortgageBank = visibleMortgageBanks.includes(selectedMortgageBank)
    ? selectedMortgageBank
    : visibleMortgageBanks[0] || selectedMortgageBank;

  const activeViewTitle =
    activeTab === 'mortgages' && displayedMortgageBank && hasMortgageViewAccess
      ? `Mortgages · ${displayedMortgageBank}`
      : VIEW_TITLES[activeTab] || 'Firm Workspace';

  // Flat, always-visible SchoolPay-styled navigation (no collapsible sub-menus)
  const navGroups: SidebarNavGroup[] = useMemo(() => {
    const practiceItems: SidebarNavItem[] = [
      { id: 'workspace', label: 'Firm Workspace', icon: LayoutGrid, tab: 'dashboard' },
      { id: 'my_workspace', label: 'My Workspace', icon: UserCircle2, tab: 'my_workspace' },
    ];

    if (!isOnlyFinanceAssistant) {
      practiceItems.push({ id: 'cases', label: 'Cases & Matters', icon: Briefcase, tab: 'catalogue' });
      if (userPermissions.canCreateCases && !isManagingPartner) {
        practiceItems.push({
          id: 'litigation_form',
          label: 'Litigation Form',
          icon: FilePlus2,
          action: () => {
            setActiveTab('catalogue');
            setIsNewCaseModalOpen(true);
          },
        });
      }
      practiceItems.push({ id: 'calendar', label: 'Calendar & Deadlines', icon: Calendar, tab: 'causelist' });
    }

    if (isSuperAdmin || isManagingPartner) {
      practiceItems.push({
        id: 'documents',
        label: 'Documents & Custody',
        icon: FolderLock,
        tab: 'documents',
      });
    }

    const financeItems: SidebarNavItem[] = [
      { id: 'mortgages', label: 'Mortgages', icon: Landmark, tab: 'mortgages' },
    ];

    if (isSidebarApprover) {
      financeItems.push({
        id: 'cash_requisitions',
        label: 'Cash Requisitions',
        icon: Banknote,
        tab: 'cash_requisitions',
        badge: cashRequisitionsBadgeCount > 0 ? cashRequisitionsBadgeCount : undefined,
      });
      financeItems.push({
        id: 'approvals',
        label: 'Approvals',
        icon: ClipboardCheck,
        tab: 'approvals',
        badge: approvalsBadgeCount > 0 ? approvalsBadgeCount : undefined,
      });
    }

    const operationsItems: SidebarNavItem[] = [
      {
        id: 'messenger',
        label: 'Team Messenger',
        icon: MessageSquare,
        tab: 'messenger',
        badge: messengerBadgeCount > 0 ? messengerBadgeCount : undefined,
      },
      {
        id: 'announcements',
        label: 'Announcements',
        icon: Megaphone,
        tab: 'announcements',
        badge: unreadAnnouncementsCount > 0 ? unreadAnnouncementsCount : undefined,
      },
    ];

    if (isStrictSuper) {
      operationsItems.splice(1, 0, {
        id: 'mail',
        label: 'Mail',
        icon: Mail,
        tab: 'mail',
      });
    }

    if (canAccessRestrictedWorkflow) {
      operationsItems.push({
        id: 'staff_workflow',
        label: 'Staff & Workflow',
        icon: Users,
        tab: 'legal_team',
      });
    }

    operationsItems.push({
      id: 'branches',
      label: 'Branches',
      icon: Building2,
      tab: 'branches',
    });

    if (canAccessRestrictedWorkflow) {
      operationsItems.push({
        id: 'audit',
        label: 'Audit Trail & Security',
        icon: ShieldCheck,
        tab: 'audit_trail',
      });
    }

    if (canAccessHr) {
      operationsItems.push({
        id: 'hr_admin',
        label: 'HR Management',
        icon: UserCog,
        tab: 'hr',
      });
    }

    if (isSuperAdmin) {
      operationsItems.push({
        id: 'settings',
        label: 'System Settings',
        icon: Sliders,
        tab: 'settings',
      });
    }

    return [
      { id: 'practice', label: 'Practice', items: practiceItems },
      { id: 'finance', label: 'Finance & Securities', items: financeItems },
      { id: 'operations', label: 'Firm & Operations', items: operationsItems },
    ];
  }, [
    isSidebarApprover,
    canAccessRestrictedWorkflow,
    canAccessHr,
    isAdmin,
    isSuperAdmin,
    isStrictSuper,
    isManagingPartner,
    isOnlyFinanceAssistant,
    userPermissions.canCreateCases,
    approvalsBadgeCount,
    cashRequisitionsBadgeCount,
    messengerBadgeCount,
    unreadAnnouncementsCount,
    setActiveTab,
    setIsNewCaseModalOpen,
  ]);

  const handleNavClick = (item: SidebarNavItem) => {
    if (item.action) {
      item.action();
    } else if (item.tab) {
      setActiveTab(item.tab);
    }
    setMobileDrawerOpen(false);
  };

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full bg-[#1B2A38] text-white select-none font-sans">
      {/* SAP S/4HANA Shell Brand Lockup (Exact h-16 alignment with top Horizon shell bar) */}
      <div className="h-16 px-4 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={() => {
            setActiveTab('dashboard');
            setMobileDrawerOpen(false);
          }}
          className="flex items-center gap-3 min-w-0 cursor-pointer text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4DB1FF]/70 rounded-lg group"
        >
          <div className="w-9 h-9 rounded-lg bg-white p-1.5 ring-1 ring-white/25 group-hover:ring-[#4DB1FF] flex items-center justify-center shrink-0 overflow-hidden shadow-xs transition-all duration-150">
            {firmLogoSrc ? (
              <img
                src={firmLogoSrc}
                alt="Muhumuza - Kiiza Advocates"
                referrerPolicy="no-referrer"
                onError={() => setLogoErrorStep((s) => s + 1)}
                className="w-full h-full object-contain"
              />
            ) : (
              <Scale className="w-4.5 h-4.5 text-[#0070F2]" />
            )}
          </div>
          <div className="min-w-0">
            <p className="font-display text-[14.5px] font-semibold text-white tracking-[-0.015em] truncate leading-tight">
              MK Case Catalogue
            </p>
            <p className="font-sans text-[11px] font-medium text-[#94A7BB] uppercase tracking-[0.06em] leading-tight mt-0.5 whitespace-nowrap">
              MUHUMUZA - KIIZA ADVOCATES
            </p>
          </div>
        </button>

        {/* Mobile close button */}
        <button
          type="button"
          onClick={() => setMobileDrawerOpen(false)}
          className="lg:hidden p-1.5 rounded-lg text-[#B5C4D4] hover:bg-white/[0.08] hover:text-white transition-colors duration-150 cursor-pointer"
          aria-label="Close navigation menu"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Fixed SAP Fiori Side Navigation Tree */}
      <nav aria-label="Primary Workspace Navigation" className="sidebar-scroll flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {navGroups.map((group) => (
          <div key={group.id} className="space-y-1">
            <p className="px-2.5 pb-1 text-[11.5px] font-semibold uppercase tracking-[0.07em] text-[#8FA3B8] leading-snug">
              {group.label}
            </p>

            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = Boolean(item.tab && activeTab === item.tab);
                const isActionItem = Boolean(item.action && !item.tab);

                if (item.id === 'mortgages') {
                  if (!hasMortgageViewAccess) {
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setActiveTab('mortgages');
                          setMobileDrawerOpen(false);
                        }}
                        className={`relative w-full h-9 flex items-center justify-between px-2.5 rounded-lg text-[13.5px] tracking-[-0.005em] transition-all duration-150 cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4DB1FF]/60 ${
                          isActive
                            ? 'bg-[#24394E] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-white/[0.12]'
                            : 'text-[#C8D4E0] hover:bg-white/[0.07] hover:text-white'
                        }`}
                      >
                        {isActive && (
                          <span
                            aria-hidden="true"
                            className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-sm bg-[#0070F2]"
                          />
                        )}
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            strokeWidth={isActive ? 2 : 1.75}
                            className={`w-[16px] h-[16px] shrink-0 transition-colors duration-150 ${
                              isActive
                                ? 'text-[#4DB1FF]'
                                : 'text-[#8FA3B8] group-hover:text-white'
                            }`}
                          />
                          <span
                            className={`truncate leading-snug ${
                              isActive ? 'font-semibold text-white' : 'font-medium'
                            }`}
                          >
                            {item.label}
                          </span>
                        </div>
                      </button>
                    );
                  }

                  return (
                    <div key={item.id} className="space-y-0.5">
                      <button
                        type="button"
                        aria-expanded={isMortgagesMenuOpen}
                        onClick={() => setIsMortgagesMenuOpen((prev) => !prev)}
                        className={`relative w-full h-9 flex items-center justify-between px-2.5 rounded-lg text-[13.5px] tracking-[-0.005em] transition-all duration-150 cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4DB1FF]/60 ${
                          isActive
                            ? 'bg-[#24394E] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-white/[0.12]'
                            : 'text-[#C8D4E0] hover:bg-white/[0.07] hover:text-white'
                        }`}
                      >
                        {isActive && (
                          <span
                            aria-hidden="true"
                            className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-sm bg-[#0070F2]"
                          />
                        )}

                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            strokeWidth={isActive ? 2 : 1.75}
                            className={`w-[16px] h-[16px] shrink-0 transition-colors duration-150 ${
                              isActive
                                ? 'text-[#4DB1FF]'
                                : 'text-[#8FA3B8] group-hover:text-white'
                            }`}
                          />
                          <span
                            className={`truncate leading-snug ${
                              isActive ? 'font-semibold text-white' : 'font-medium'
                            }`}
                          >
                            {item.label}
                          </span>
                        </div>

                        <ChevronDown
                          className={`w-3.5 h-3.5 shrink-0 text-[#8FA3B8] group-hover:text-white transition-transform duration-150 ${
                            isMortgagesMenuOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      {isMortgagesMenuOpen && (
                        <div
                          role="region"
                          aria-label="Mortgage Banks"
                          className="ml-3.5 pl-2.5 py-0.5 border-l border-white/[0.12] space-y-0.5"
                        >
                          {visibleMortgageBanks.map((bank) => {
                            const isSelectedBank =
                              activeTab === 'mortgages' && selectedMortgageBank === bank;

                            return (
                              <button
                                key={bank}
                                type="button"
                                onClick={() => {
                                  openMortgageBank(bank);
                                  setMobileDrawerOpen(false);
                                }}
                                className={`w-full min-h-[32px] px-2.5 py-1.5 rounded-md flex items-center gap-2 text-left text-[12.5px] leading-snug transition-all duration-150 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4DB1FF]/60 ${
                                  isSelectedBank
                                    ? 'bg-[#0070F2]/25 text-white font-semibold ring-1 ring-[#4DB1FF]/35'
                                    : 'text-[#B5C4D4] hover:bg-white/[0.07] hover:text-white font-medium'
                                }`}
                              >
                                <span
                                  aria-hidden="true"
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 transition-colors ${
                                    isSelectedBank ? 'bg-[#4DB1FF]' : 'bg-white/25'
                                  }`}
                                />
                                <span className="truncate">{bank}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                }

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item)}
                    className={`relative w-full h-9 flex items-center justify-between px-2.5 rounded-lg text-[13.5px] tracking-[-0.005em] transition-all duration-150 cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4DB1FF]/60 ${
                      isActive
                        ? 'bg-[#24394E] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-white/[0.12]'
                        : 'text-[#C8D4E0] hover:bg-white/[0.07] hover:text-white'
                    }`}
                  >
                    {/* SAP Horizon Blue Active Indicator Rail */}
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-sm bg-[#0070F2]"
                      />
                    )}

                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        strokeWidth={isActive ? 2 : 1.75}
                        className={`w-[16px] h-[16px] shrink-0 transition-colors duration-150 ${
                          isActive
                            ? 'text-[#4DB1FF]'
                            : 'text-[#8FA3B8] group-hover:text-white'
                        }`}
                      />
                      <span
                        className={`truncate leading-snug ${
                          isActive ? 'font-semibold text-white' : 'font-medium'
                        }`}
                      >
                        {item.label}
                      </span>
                    </div>

                    {item.badge !== undefined ? (
                      <span
                        className={`inline-flex items-center justify-center px-1.5 h-[19px] min-w-[21px] rounded-[4px] font-mono text-[11px] font-semibold tabular-nums leading-none shrink-0 transition-colors duration-150 ${
                          isActive
                            ? 'bg-[#0070F2] text-white'
                            : 'bg-white/[0.11] text-[#E2E8F0] group-hover:bg-white/[0.18] group-hover:text-white'
                        }`}
                      >
                        {item.badge}
                      </span>
                    ) : isActionItem ? (
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8FA3B8] group-hover:text-[#4DB1FF] transition-colors shrink-0">
                        + New
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Anchored SAP Shell User Footer */}
      <div className="p-3 border-t border-white/[0.08] bg-[#15222E] shrink-0">
        <div className="flex items-center justify-between gap-2.5 p-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.07] ring-1 ring-white/[0.08] transition-colors duration-150">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#0070F2] text-white text-[11.5px] font-display font-semibold flex items-center justify-center shrink-0">
              {getUserInitials(effectiveUser?.name)}
            </div>
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-white truncate leading-snug">
                {effectiveUser?.name || 'Firm Staff'}
              </p>
              <p className="text-[11.5px] text-[#94A7BB] truncate leading-snug mt-0.5">
                {resolveRoleDisplayTitle(effectiveUser?.role, effectiveUser?.roleTitle, effectiveUser?.roleId)}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={logout}
            title="Sign Out"
            aria-label="Sign Out"
            className="p-1.5 rounded-lg text-[#94A7BB] hover:text-rose-300 hover:bg-rose-500/15 transition-colors duration-150 cursor-pointer shrink-0"
          >
            <LogOut className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen w-full flex bg-[#F5F6F7] dark:bg-[#12171C] text-[#1D2D3E] dark:text-slate-100 font-sans print:bg-white">
      {/* Desktop Fixed Non-Collapsible SAP Shell Navigation Rail (w-64) */}
      <aside className="no-print hidden lg:flex flex-col w-64 shrink-0 border-r border-[#2B3E50] sticky top-0 h-screen">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileDrawerOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#15222E]/65 backdrop-blur-xs"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <div className="relative z-10 w-64 max-w-[82vw] h-full shadow-2xl">
            {renderSidebarContent()}
          </div>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* SAP Morning Horizon Shell Bar (h-16 aligned with sidebar brand header) */}
        <header className="no-print sticky top-0 z-30 h-16 bg-white dark:bg-[#1D232A] border-b border-[#D9DFE6] dark:border-[#2E3742] px-4 sm:px-6 flex items-center justify-between gap-4">
          {/* Left: Mobile Drawer Toggle + Active View Title & Branch/Staff Context */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              className="lg:hidden p-2 -ml-1 rounded-lg text-[#556B82] dark:text-slate-300 hover:text-[#0070F2] hover:bg-[#EBF5FF] dark:hover:bg-slate-800 transition-colors duration-150 cursor-pointer shrink-0"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="font-display text-base sm:text-lg font-semibold text-[#1D2D3E] dark:text-white tracking-tight truncate leading-snug">
                  {activeViewTitle}
                </h1>
              </div>
              <div className="flex items-center gap-1.5 text-xs text-[#556B82] dark:text-slate-400 min-w-0 leading-snug">
                <div className="relative inline-flex items-center max-w-[190px]">
                  <select
                    aria-label="Select active branch"
                    value={selectedBranchFilter || 'all'}
                    onChange={(e) => setSelectedBranchFilter(e.target.value)}
                    className="appearance-none bg-transparent pr-4 text-xs font-semibold text-[#0064D9] dark:text-[#4DB1FF] hover:text-[#0040B0] dark:hover:text-white focus:outline-none cursor-pointer truncate max-w-[180px]"
                  >
                    {branchOptions.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-3 h-3 text-[#556B82] pointer-events-none -ml-3.5 shrink-0" />
                </div>
                <span aria-hidden="true" className="hidden sm:inline text-[#C5CED7] dark:text-slate-700">
                  /
                </span>
                <span className="hidden sm:inline truncate text-[#556B82] dark:text-slate-400">
                  {effectiveUser?.name || 'Firm Staff'}
                </span>
              </div>
            </div>
          </div>

          {/* Center: Live System Date (Day, Month, Year) & 24-Hour Clock */}
          <HeaderLiveClock />

          {/* Right: Global Enterprise Search, Notification Bell, and Logged-In User Display */}
          <div className="flex items-center gap-2.5 shrink-0">
            {/* Global Search Input */}
            <div className="relative hidden sm:block w-44 md:w-52 lg:w-64 xl:w-72">
              <Search
                className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none transition-colors ${
                  searchQuery ? 'text-[#0070F2]' : 'text-[#556B82]'
                }`}
              />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchChange?.(e.target.value)}
                placeholder="Search Case ID, client, branch code..."
                aria-label="Global search across Case ID, client names, and branch codes"
                className={`w-full h-9 pl-9 pr-8 text-[13px] rounded-lg text-[#1D2D3E] dark:text-slate-100 placeholder:text-[#556B82]/75 focus:outline-none transition-all duration-150 border ${
                  searchQuery
                    ? 'bg-white dark:bg-[#242C35] border-[#0070F2] ring-2 ring-[#0070F2]/15'
                    : 'bg-[#F5F6F7] dark:bg-[#242C35] border-[#D9DFE6] dark:border-[#2E3742] hover:border-[#BCC6D2] focus:bg-white dark:focus:bg-[#242C35] focus:border-[#0070F2] focus:ring-2 focus:ring-[#0070F2]/15'
                }`}
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => onSearchChange?.('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[#556B82] hover:text-[#1D2D3E] dark:hover:text-white p-0.5 transition-colors cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : (
                <kbd className="hidden lg:inline-flex items-center justify-center absolute right-2.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-[11px] font-mono font-semibold text-[#556B82] bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded pointer-events-none">
                  /
                </kbd>
              )}
            </div>

            {/* Notification Bell with SAP Horizon Badge */}
            <div ref={notifRef} className="relative">
              <button
                type="button"
                onClick={() => setNotifPopoverOpen((o) => !o)}
                aria-label="Notifications"
                title="Notifications"
                className="relative w-9 h-9 rounded-lg bg-white dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742] text-[#556B82] dark:text-slate-300 hover:text-[#0070F2] dark:hover:text-white hover:bg-[#EBF5FF]/60 dark:hover:bg-slate-700/80 hover:border-[#0070F2]/50 transition-all duration-150 flex items-center justify-center cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                {bellUnreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-[4px] bg-[#0070F2] text-white font-mono text-[11px] font-semibold flex items-center justify-center tabular-nums ring-2 ring-white dark:ring-[#1D232A]">
                    {bellUnreadCount > 9 ? '9+' : bellUnreadCount}
                  </span>
                )}
              </button>

              {notifPopoverOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 max-w-[90vw] bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg shadow-[0_18px_40px_-14px_rgba(29,45,62,0.22)] z-50 overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7] dark:bg-[#242C35] flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-display text-[13.5px] font-semibold text-[#1D2D3E] dark:text-white leading-snug">
                        {canAccessApprovals || canAccessRestrictedWorkflow || canAccessCashRequisitions || canApproveRequisitions
                          ? 'Firm & Workflow Notifications'
                          : 'Court & Matter Notifications'}
                      </p>
                      <p className="text-xs text-[#556B82] dark:text-slate-400 tabular-nums leading-snug">
                        {bellUnreadCount} unread · {activeNotificationRules.hearingLeadDays}d lead window
                        {activeNotificationRules.branchScopedAlerts ? ` · ${activeBranchLabel}` : ' · All branches'}
                      </p>
                    </div>
                    {activeNotificationRules.allowMarkAllRead && bellUnreadCount > 0 && (
                      <button
                        type="button"
                        onClick={markAllUnifiedNotificationsRead}
                        className="text-[11px] font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer shrink-0"
                      >
                        Mark all read
                      </button>
                    )}
                  </div>

                  <div className="max-h-80 overflow-y-auto divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
                    {unifiedNotifications.length === 0 ? (
                      <div className="p-6 text-center text-xs text-[#556B82] dark:text-slate-400">
                        No notifications matching active rules for {activeBranchLabel}.
                      </div>
                    ) : (
                      unifiedNotifications.slice(0, 10).map((item) => (
                        <div
                          key={item.id}
                          className={`px-4 py-3 hover:bg-[#F5F6F7] dark:hover:bg-slate-800/60 transition space-y-1 ${
                            item.unread ? 'bg-[#EBF5FF]/55 dark:bg-[#0070F2]/10' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <button
                              type="button"
                              onClick={() => handleOpenUnifiedNotification(item)}
                              className="font-mono font-semibold text-[#0057D2] dark:text-[#4DB1FF] inline-flex items-center gap-1.5 min-w-0 truncate cursor-pointer text-left"
                            >
                              <span className="truncate">{item.code}</span>
                            </button>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-semibold ${getBadgeToneClass(
                                  item.badgeTone
                                )}`}
                              >
                                {item.badgeLabel}
                              </span>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleOpenUnifiedNotification(item)}
                            className="w-full text-left cursor-pointer space-y-0.5"
                          >
                            <p className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 truncate">
                              {item.title}
                            </p>
                            <p className="text-[11px] text-[#556B82] dark:text-slate-400 truncate">
                              {item.subtitle}
                            </p>
                            <p className="text-xs text-[#1D2D3E]/85 dark:text-slate-300 line-clamp-2">
                              {item.body}
                            </p>
                          </button>

                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <span className="text-[10px] text-[#556B82] tabular-nums">
                              {getCategoryLabel(item.category)} · {item.timestampLabel}
                            </span>
                            {item.unread && (
                              <button
                                type="button"
                                onClick={() => markUnifiedNotificationRead(item)}
                                className="text-[10px] font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer shrink-0"
                              >
                                Mark read
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="px-4 py-2.5 border-t border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7] dark:bg-[#242C35] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab('announcements');
                          setNotifPopoverOpen(false);
                        }}
                        className="text-xs font-semibold text-[#556B82] dark:text-slate-300 hover:text-[#0070F2] dark:hover:text-white cursor-pointer"
                      >
                        Announcements
                      </button>
                      {(canAccessCashRequisitions || canAccessHr) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (canAccessCashRequisitions) {
                              setActiveTab('cash_requisitions');
                            } else {
                              if (typeof window !== 'undefined') {
                                window.dispatchEvent(
                                  new CustomEvent('mk_open_hr_subtab', { detail: 'erequisition' })
                                );
                              }
                              setActiveTab('hr');
                            }
                            setNotifPopoverOpen(false);
                          }}
                          className="text-xs font-semibold text-[#556B82] dark:text-slate-300 hover:text-[#0070F2] dark:hover:text-white cursor-pointer"
                        >
                          {canAccessCashRequisitions ? 'Requisitions' : 'eRequisition'}
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTab('settings');
                            setNotifPopoverOpen(false);
                          }}
                          className="text-xs font-semibold text-[#556B82] dark:text-slate-300 hover:text-[#0070F2] dark:hover:text-white cursor-pointer"
                        >
                          Rules
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('causelist');
                        setNotifPopoverOpen(false);
                      }}
                      className="text-xs font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer"
                    >
                      Calendar &amp; Deadlines →
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Logged-in SAP Fiori User Chip */}
            <div
              className="h-9 pl-1.5 pr-3 rounded-lg bg-[#F5F6F7] hover:bg-[#EBF5FF]/70 dark:bg-[#242C35] dark:hover:bg-slate-700/80 border border-[#D9DFE6] hover:border-[#0070F2]/50 dark:border-[#2E3742] transition-colors duration-150 inline-flex items-center gap-2 shrink-0 max-w-[210px] sm:max-w-[240px]"
              title={`${effectiveUser?.name || 'Firm Staff'} · ${resolveRoleDisplayTitle(effectiveUser?.role, effectiveUser?.roleTitle, effectiveUser?.roleId)}`}
            >
              <div className="w-6 h-6 rounded-md bg-[#0070F2] text-white text-[10px] font-display font-bold flex items-center justify-center shrink-0">
                {getUserInitials(effectiveUser?.name)}
              </div>
              <div className="min-w-0 leading-tight">
                <p className="font-display text-xs font-bold text-[#1D2D3E] dark:text-white truncate">
                  {effectiveUser?.name || 'Firm Staff'}
                </p>
                <p className="text-[10px] text-[#556B82] dark:text-slate-400 truncate hidden sm:block">
                  {resolveRoleDisplayTitle(effectiveUser?.role, effectiveUser?.roleTitle, effectiveUser?.roleId)}
                </p>
              </div>
            </div>
          </div>
        </header>

        {/* Mobile Global Search Bar (< sm screens) */}
        <div className="sm:hidden px-4 py-2.5 bg-white dark:bg-[#1D232A] border-b border-[#D9DFE6] dark:border-[#2E3742] no-print">
          <div className="relative">
            <Search
              className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none ${
                searchQuery ? 'text-[#0070F2]' : 'text-[#556B82]'
              }`}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange?.(e.target.value)}
              placeholder="Search Case ID, client, branch code..."
              aria-label="Global search across Case ID, client names, and branch codes"
              className="w-full h-9 pl-9 pr-8 text-xs bg-[#F5F6F7] dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg text-[#1D2D3E] dark:text-slate-100 placeholder:text-[#556B82]/75 focus:outline-none focus:bg-white dark:focus:bg-[#242C35] focus:border-[#0070F2] focus:ring-2 focus:ring-[#0070F2]/15 transition-all duration-150"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange?.('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#556B82] hover:text-[#1D2D3E] dark:hover:text-white p-0.5 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Main Viewport Canvas */}
        <main className="flex-1 min-w-0 bg-[#F5F6F7] dark:bg-[#12171C] print:bg-white">
          <div className="w-full max-w-[1440px] mx-auto p-4 sm:p-6 space-y-5 pb-24 lg:pb-8 print:p-0">
            {children}
          </div>
        </main>
      </div>

      {/* Persistent Latest Unread Notification Popup — SAP Fiori Toast Banner */}
      {activeNotificationRules.persistentUnreadPopup && latestUnreadNotification && (
        <aside
          role="alert"
          aria-live="polite"
          className="fixed bottom-20 left-3 right-3 sm:left-auto sm:bottom-5 sm:right-5 sm:w-[396px] z-40 no-print bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg shadow-[0_20px_45px_-14px_rgba(29,45,62,0.28)] overflow-hidden"
        >
          {/* SAP Shell Notification Header Bar */}
          <div className="bg-[#1B2A38] border-b border-[#0070F2]/40 text-white px-4 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="w-3.5 h-3.5 text-[#4DB1FF] shrink-0" />
              <span className="font-display text-xs font-bold tracking-tight truncate">
                Latest Unread · {getCategoryLabel(latestUnreadNotification.category)}
              </span>
            </div>
            <span className="px-2 py-0.5 rounded bg-[#0070F2] text-white text-[10px] font-semibold tabular-nums shrink-0">
              {bellUnreadCount > 1 ? `1 of ${bellUnreadCount} unread` : '1 unread'}
            </span>
          </div>

          {/* Notification Body */}
          <div className="px-4 py-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-xs font-bold text-[#0057D2] dark:text-[#4DB1FF] truncate">
                {latestUnreadNotification.code}
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-semibold shrink-0 tabular-nums ${getBadgeToneClass(
                  latestUnreadNotification.badgeTone
                )}`}
              >
                {latestUnreadNotification.badgeLabel}
              </span>
            </div>

            <p className="text-xs font-semibold text-[#1D2D3E] dark:text-white leading-snug">
              {latestUnreadNotification.title}
            </p>

            <p className="text-[11px] text-[#556B82] dark:text-slate-300">
              {latestUnreadNotification.subtitle}
            </p>

            <div className="bg-[#F5F6F7] dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-3 py-2 text-xs text-[#1D2D3E] dark:text-slate-200 leading-relaxed">
              {latestUnreadNotification.body}
            </div>

            <p className="text-[11px] text-[#556B82] tabular-nums">
              {latestUnreadNotification.timestampLabel}
            </p>
          </div>

          {/* Footer Actions */}
          <div className="px-4 py-2.5 bg-[#F5F6F7] dark:bg-[#242C35] border-t border-[#D9DFE6] dark:border-[#2E3742] flex items-center justify-between gap-2">
            {activeNotificationRules.allowMarkAllRead && bellUnreadCount > 1 ? (
              <button
                type="button"
                onClick={markAllUnifiedNotificationsRead}
                className="text-[11px] font-semibold text-[#556B82] hover:text-[#0070F2] dark:text-slate-400 dark:hover:text-[#4DB1FF] transition-colors cursor-pointer"
              >
                Mark all read
              </button>
            ) : (
              <span className="text-[10px] text-[#556B82]">Remains visible until read</span>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => markUnifiedNotificationRead(latestUnreadNotification)}
                className="h-8 px-2.5 rounded-lg border border-[#BCC6D2] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] hover:bg-[#F5F6F7] hover:border-[#0070F2] dark:hover:bg-slate-800 text-[#1D2D3E] dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1 transition-all duration-150 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5 text-[#0070F2]" />
                <span>Mark Read</span>
              </button>
              <button
                type="button"
                onClick={() => handleOpenUnifiedNotification(latestUnreadNotification)}
                className="h-8 px-3 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] active:bg-[#0040B0] text-white text-xs font-semibold inline-flex items-center gap-1 shadow-xs transition-all duration-150 cursor-pointer"
              >
                <span>{activeNotificationRules.markReadOnOpen ? 'Open & Read' : 'Open'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </aside>
      )}

      {activeReviewLeaveId && (
        <LeaveReviewModal
          leaveId={activeReviewLeaveId}
          onClose={() => setActiveReviewLeaveId(null)}
          onDecisionComplete={() => {
            invalidatePbCache('pb:list:leave_requests');
            emitLeaveWorkflowUpdated({ source: 'leave_review_modal' });
            void refreshLeaveAlerts(true);
          }}
        />
      )}
    </div>
  );
};

export default DashboardLayout;
