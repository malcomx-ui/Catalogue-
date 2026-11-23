import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useApp, NavigationTab } from '../context/AppContext';
import { getEffectiveUser, isUserAdmin } from '../lib/supabase';
import { isSuperAdminUser, canAccessRestrictedWorkflowNav } from '../lib/hrSupabase';
import type { RequisitionNotification } from '../lib/cashRequisitionStore';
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
  PanelLeftClose,
  PanelLeftOpen,
  LogOut,
  Scale,
  Sliders,
  Banknote,
  Bell,
  ChevronDown,
  Check,
  ArrowRight,
  Clock,
} from 'lucide-react';

export interface DashboardLayoutProps {
  currentUser?: any;
  searchQuery?: string;
  onSearchChange?: (q: string) => void;
  approvalsBadgeCount?: number;
  cashRequisitionsBadgeCount?: number;
  messengerBadgeCount?: number;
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
  catalogue: 'Cases & Matters',
  clients: 'Clients Directory',
  causelist: 'Calendar & Deadlines',
  documents: 'Documents & Custody',
  mortgages: 'Mortgages & Securities',
  debt_recovery: 'Debt Recovery',
  cash_requisitions: 'Cash Requisitions',
  approvals: 'Approvals Queue',
  messenger: 'Team Messenger',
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

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({
  currentUser: propUser,
  searchQuery = '',
  onSearchChange,
  approvalsBadgeCount = 3,
  cashRequisitionsBadgeCount = 2,
  messengerBadgeCount = 2,
  decisionNotifications = [],
  onMarkAllDecisionNotificationsRead,
  onMarkDecisionNotificationRead,
  children,
}) => {
  const {
    activeTab,
    setActiveTab,
    setIsNewCaseModalOpen,
    branches,
    selectedBranchFilter,
    setSelectedBranchFilter,
    currentUser: ctxUser,
    cases,
    hearings,
    systemSettings,
    logout,
  } = useApp();

  const effectiveUser = useMemo(() => getEffectiveUser(propUser || ctxUser), [propUser, ctxUser]);
  const isSuperAdmin = isSuperAdminUser(effectiveUser);
  const isAdmin = isUserAdmin(effectiveUser);
  const canAccessRestrictedWorkflow = canAccessRestrictedWorkflowNav(effectiveUser);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [logoErrorStep, setLogoErrorStep] = useState(0);
  const [notifPopoverOpen, setNotifPopoverOpen] = useState(false);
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
        isSuperAdmin,
        selectedBranchFilter,
        userBranchId: effectiveUser?.branchId,
        userBranchName: effectiveUser?.branchName,
        decisionNotifications,
        hearings,
        cases,
        approvalsBadgeCount,
        readAlertIds,
        announcements: firmAnnouncements,
      }),
    [
      systemSettings?.notificationRules,
      canAccessRestrictedWorkflow,
      isSuperAdmin,
      selectedBranchFilter,
      effectiveUser?.branchId,
      effectiveUser?.branchName,
      decisionNotifications,
      hearings,
      cases,
      approvalsBadgeCount,
      readAlertIds,
      firmAnnouncements,
    ]
  );

  const unreadAnnouncementsCount = useMemo(
    () => unreadUnifiedNotifications.filter((item) => item.category === 'announcement').length,
    [unreadUnifiedNotifications]
  );

  const markUnifiedNotificationRead = (item: UnifiedNotificationItem) => {
    if (item.requisitionNotificationId) {
      onMarkDecisionNotificationRead?.(item.requisitionNotificationId);
      return;
    }
    setReadAlertIds((prev) => {
      if (prev.includes(item.id)) return prev;
      const next = [...prev, item.id];
      persistReadAlertIds(alertReadStorageKey, next);
      return next;
    });
  };

  const markAllUnifiedNotificationsRead = () => {
    if (canAccessRestrictedWorkflow && onMarkAllDecisionNotificationsRead) {
      onMarkAllDecisionNotificationsRead();
    }
    const localIds = unifiedNotifications
      .filter((item) => !item.requisitionNotificationId)
      .map((item) => item.id);
    if (localIds.length > 0) {
      setReadAlertIds((prev) => {
        const next = Array.from(new Set([...prev, ...localIds]));
        persistReadAlertIds(alertReadStorageKey, next);
        return next;
      });
    }
  };

  const handleOpenUnifiedNotification = (item: UnifiedNotificationItem) => {
    if (activeNotificationRules.markReadOnOpen) {
      markUnifiedNotificationRead(item);
    }
    setActiveTab(item.targetTab);
    setNotifPopoverOpen(false);
  };

  const bellUnreadCount = unreadUnifiedNotifications.length;

  const getBadgeToneClass = (tone: UnifiedNotificationItem['badgeTone']) => {
    switch (tone) {
      case 'danger':
        return 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300';
      case 'success':
        return 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300';
      case 'warning':
        return 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300';
      case 'gold':
        return 'bg-[#FBF5E8] dark:bg-[#D99B26]/15 text-[#9A6B11] dark:text-[#F5D28B]';
      default:
        return 'bg-slate-100 dark:bg-slate-800 text-[#000065] dark:text-slate-200';
    }
  };

  const getCategoryLabel = (category: UnifiedNotificationItem['category']) => {
    if (category === 'announcement') return 'Firm Announcement';
    if (category === 'requisition') return 'Cash Requisition';
    if (category === 'approval') return 'Approvals Queue';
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
      { id: 'fpt', name: 'Fort Portal Branch' },
      { id: 'mbr', name: 'Mbarara Branch' },
      { id: 'msk', name: 'Masaka Branch' },
      { id: 'jnj', name: 'Jinja Branch' },
      { id: 'msd', name: 'Masindi Branch' },
      { id: 'glu', name: 'Gulu Branch' },
    ];
  }, [branches]);

  const activeBranchLabel = useMemo(() => {
    const found = branchOptions.find((b) => b.id === (selectedBranchFilter || 'all'));
    if (found) return found.name;
    return effectiveUser?.branchName || 'Kampala Central (Head Office)';
  }, [branchOptions, selectedBranchFilter, effectiveUser?.branchName]);

  const activeViewTitle = VIEW_TITLES[activeTab] || 'Firm Workspace';

  // Flat, always-visible SchoolPay-styled navigation (no collapsible sub-menus)
  const navGroups: SidebarNavGroup[] = useMemo(() => {
    const practiceItems: SidebarNavItem[] = [
      { id: 'workspace', label: 'Firm Workspace', icon: LayoutGrid, tab: 'dashboard' },
      { id: 'cases', label: 'Cases & Matters', icon: Briefcase, tab: 'catalogue' },
      {
        id: 'litigation_form',
        label: 'Litigation Form',
        icon: FilePlus2,
        action: () => {
          setActiveTab('catalogue');
          setIsNewCaseModalOpen(true);
        },
      },
      { id: 'calendar', label: 'Calendar & Deadlines', icon: Calendar, tab: 'causelist' },
    ];

    if (isSuperAdmin) {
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

    if (canAccessRestrictedWorkflow) {
      financeItems.push(
        {
          id: 'cash_requisitions',
          label: 'Cash Requisitions',
          icon: Banknote,
          tab: 'cash_requisitions',
          badge: cashRequisitionsBadgeCount > 0 ? cashRequisitionsBadgeCount : undefined,
        },
        {
          id: 'approvals',
          label: 'Approvals',
          icon: ClipboardCheck,
          tab: 'approvals',
          badge: approvalsBadgeCount > 0 ? approvalsBadgeCount : undefined,
        }
      );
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

    if (isSuperAdmin) {
      operationsItems.push({
        id: 'hr_admin',
        label: 'HR Management',
        icon: UserCog,
        tab: 'hr',
      });
    }

    if (isAdmin) {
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
    canAccessRestrictedWorkflow,
    isSuperAdmin,
    isAdmin,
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

  const renderSidebarContent = (compact: boolean) => (
    <div className="flex flex-col h-full bg-gradient-to-b from-[#000065] via-[#00005B] to-[#000049] text-white select-none font-sans">
      {/* Executive Firm Brand Lockup */}
      <div className="h-[72px] px-4 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={() => {
            setActiveTab('dashboard');
            setMobileDrawerOpen(false);
          }}
          className="flex items-center gap-3 min-w-0 cursor-pointer text-left focus:outline-none group"
        >
          <div className="w-9 h-9 rounded-[10px] bg-white p-1.5 ring-1 ring-white/25 group-hover:ring-[#E8C06B]/70 flex items-center justify-center shrink-0 overflow-hidden shadow-[0_2px_10px_rgba(0,0,0,0.22)] transition-all duration-200">
            {firmLogoSrc ? (
              <img
                src={firmLogoSrc}
                alt="Muhumuza - Kiiza Advocates"
                referrerPolicy="no-referrer"
                onError={() => setLogoErrorStep((s) => s + 1)}
                className="w-full h-full object-contain"
              />
            ) : (
              <Scale className="w-4.5 h-4.5 text-[#000065]" />
            )}
          </div>
          {!compact && (
            <div className="min-w-0">
              <p className="font-display text-[14.5px] font-bold text-white tracking-[-0.015em] truncate leading-tight">
                MK Case Catalogue
              </p>
              <p className="font-sans text-[9px] font-semibold text-white uppercase tracking-[0.085em] leading-none mt-1.5 whitespace-nowrap">
                MUHUMUZA - KIIZA ADVOCATES
              </p>
            </div>
          )}
        </button>

        {/* Mobile close button */}
        <button
          type="button"
          onClick={() => setMobileDrawerOpen(false)}
          className="lg:hidden p-1.5 rounded-lg text-indigo-200/80 hover:bg-white/[0.10] hover:text-white transition-colors duration-150 cursor-pointer"
          aria-label="Close navigation menu"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Enterprise Legal Portal Navigation (Clean, flat 1-click hierarchy) */}
      <nav className="sidebar-scroll flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {navGroups.map((group, groupIdx) => (
          <div key={group.id} className="space-y-1">
            {!compact ? (
              <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-indigo-200/50">
                {group.label}
              </p>
            ) : groupIdx > 0 ? (
              <div className="mx-2 my-2 border-t border-white/[0.08]" />
            ) : null}

            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = Boolean(item.tab && activeTab === item.tab);
                const isActionItem = Boolean(item.action && !item.tab);

                return (
                  <button
                    key={item.id}
                    type="button"
                    title={compact ? item.label : undefined}
                    onClick={() => handleNavClick(item)}
                    className={`relative w-full h-9 flex items-center ${
                      compact ? 'justify-center px-2' : 'justify-between px-2.5'
                    } rounded-[8px] text-[13px] font-medium tracking-[-0.006em] transition-all duration-150 cursor-pointer group ${
                      isActive
                        ? 'bg-white/[0.13] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_1px_3px_rgba(0,0,28,0.22)] ring-1 ring-white/[0.12]'
                        : 'text-indigo-100/[0.78] hover:bg-white/[0.07] hover:text-white'
                    }`}
                  >
                    {/* Restrained Champagne Gold Active Rail */}
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-r-full bg-[#E8C06B]"
                      />
                    )}

                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        strokeWidth={isActive ? 2 : 1.7}
                        className={`w-[16px] h-[16px] shrink-0 transition-colors duration-150 ${
                          isActive
                            ? 'text-[#E8C06B]'
                            : 'text-indigo-200/65 group-hover:text-white'
                        }`}
                      />
                      {!compact && (
                        <span
                          className={`truncate leading-none ${
                            isActive ? 'font-semibold text-white' : 'font-medium'
                          }`}
                        >
                          {item.label}
                        </span>
                      )}
                    </div>

                    {!compact && item.badge !== undefined ? (
                      <span
                        className={`inline-flex items-center justify-center px-1.5 h-[18px] min-w-[20px] rounded-full text-[10px] font-semibold tabular-nums leading-none shrink-0 transition-colors duration-150 ${
                          isActive
                            ? 'bg-[#E8C06B] text-[#000065]'
                            : 'bg-white/[0.13] text-indigo-100 group-hover:bg-white/[0.20] group-hover:text-white'
                        }`}
                      >
                        {item.badge}
                      </span>
                    ) : !compact && isActionItem ? (
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-200/45 group-hover:text-[#E8C06B] transition-colors shrink-0">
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

      {/* Anchored Executive Staff Profile Footer */}
      <div className="p-3 border-t border-white/[0.08] bg-[#000046]/45 shrink-0">
        <div
          className={`flex items-center ${
            compact ? 'justify-center' : 'justify-between gap-2.5'
          } p-2 rounded-[10px] bg-white/[0.05] hover:bg-white/[0.09] ring-1 ring-white/[0.08] transition-colors duration-150`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-white/[0.10] ring-1 ring-[#E8C06B]/45 text-[#E8C06B] text-[11px] font-display font-bold flex items-center justify-center shrink-0">
              {getUserInitials(effectiveUser?.name)}
            </div>
            {!compact && (
              <div className="min-w-0">
                <p className="text-[12.5px] font-semibold text-white truncate leading-tight">
                  {effectiveUser?.name || 'Firm Staff'}
                </p>
                <p className="text-[11px] text-indigo-200/65 truncate leading-tight mt-0.5">
                  {effectiveUser?.roleTitle || effectiveUser?.role || 'Advocate'}
                </p>
              </div>
            )}
          </div>

          {!compact && (
            <button
              type="button"
              onClick={logout}
              title="Sign Out"
              aria-label="Sign Out"
              className="p-1.5 rounded-lg text-indigo-200/65 hover:text-rose-200 hover:bg-rose-500/20 transition-colors duration-150 cursor-pointer shrink-0"
            >
              <LogOut className="w-4 h-4" strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen w-full flex bg-[#F5F7FB] dark:bg-slate-950 text-[#0F1336] dark:text-slate-100 font-sans print:bg-white">
      {/* Desktop Fixed / Collapsible Left Sidebar (#000065 Firm Navy, w-64) */}
      <aside
        className={`no-print hidden lg:flex flex-col shrink-0 border-r border-[#00004A] sticky top-0 h-screen transition-[width] duration-200 ${
          sidebarCollapsed ? 'w-[74px]' : 'w-64'
        }`}
      >
        {renderSidebarContent(sidebarCollapsed)}
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileDrawerOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#00004A]/60 backdrop-blur-xs"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <div className="relative z-10 w-64 max-w-[82vw] h-full shadow-2xl">
            {renderSidebarContent(false)}
          </div>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Header Bar */}
        <header className="no-print sticky top-0 z-30 h-16 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-[#DFE5F2] dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-4">
          {/* Left: Toggles + Active View Title & Branch/Staff Context */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              className="lg:hidden p-2 -ml-1 rounded-lg text-slate-600 dark:text-slate-300 hover:text-[#000065] hover:bg-[#EEF1FA] dark:hover:bg-slate-800 transition-colors duration-150 cursor-pointer shrink-0"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => setSidebarCollapsed((c) => !c)}
              className="hidden lg:inline-flex p-1.5 -ml-1 rounded-lg text-slate-400 hover:text-[#000065] dark:hover:text-white hover:bg-[#EEF1FA] dark:hover:bg-slate-800 cursor-pointer shrink-0 transition-colors duration-150"
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <h1 className="font-display text-[15px] sm:text-base font-bold text-[#000065] dark:text-white tracking-tight truncate">
                  {activeViewTitle}
                </h1>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 min-w-0">
                <div className="relative inline-flex items-center max-w-[190px]">
                  <select
                    aria-label="Select active branch"
                    value={selectedBranchFilter || 'all'}
                    onChange={(e) => setSelectedBranchFilter(e.target.value)}
                    className="appearance-none bg-transparent pr-4 font-medium text-slate-600 dark:text-slate-300 hover:text-[#000065] dark:hover:text-white focus:outline-none cursor-pointer truncate max-w-[180px]"
                  >
                    {branchOptions.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-3 h-3 text-slate-400 pointer-events-none -ml-3.5 shrink-0" />
                </div>
                <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-700">
                  /
                </span>
                <span className="hidden sm:inline truncate text-slate-500 dark:text-slate-400">
                  {effectiveUser?.name || 'Firm Staff'}
                </span>
              </div>
            </div>
          </div>

          {/* Center: Live Current Date (Day, Month, Year) & 24-Hour Clock */}
          <div
            className="hidden md:flex items-center gap-2.5 h-9 px-3 rounded-lg bg-[#F5F7FB] dark:bg-slate-800/80 border border-[#DFE5F2] dark:border-slate-700/80 shrink-0 tabular-nums"
            aria-label={`Current date and time: ${formattedDate}, ${formattedTime24}`}
          >
            <div className="flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-[#000065] dark:text-[#E8C06B] shrink-0" />
              <span className="text-xs font-semibold text-[#0F1336] dark:text-slate-200 whitespace-nowrap">
                {formattedDate}
              </span>
            </div>
            <span aria-hidden="true" className="h-3.5 w-px bg-[#DFE5F2] dark:bg-slate-700 shrink-0" />
            <div className="flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-[#D99B26] shrink-0" />
              <span className="font-mono text-xs font-bold text-[#000065] dark:text-[#E8C06B] tracking-tight whitespace-nowrap">
                {formattedTime24}
              </span>
            </div>
          </div>

          {/* Right: Global Search Input, Notification Bell, and Logged-In User Display on one baseline */}
          <div className="flex items-center gap-2.5 shrink-0">
            {/* Global Search Input (Case ID, Client Name, Branch Code) */}
            <div className="relative hidden sm:block w-44 md:w-52 lg:w-64 xl:w-72">
              <Search
                className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none transition-colors ${
                  searchQuery ? 'text-[#D99B26]' : 'text-slate-400'
                }`}
              />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchChange?.(e.target.value)}
                placeholder="Search Case ID, client, branch code..."
                aria-label="Global search across Case ID, client names, and branch codes"
                className={`w-full h-9 pl-9 pr-8 text-xs rounded-lg text-[#0F1336] dark:text-slate-100 placeholder:text-slate-400 focus:outline-none transition-all duration-200 border ${
                  searchQuery
                    ? 'bg-white dark:bg-slate-800 border-[#D99B26] ring-2 ring-[#D99B26]/20'
                    : 'bg-[#F5F7FB] dark:bg-slate-800 border-[#DFE5F2] dark:border-slate-700 hover:border-[#000065]/30 focus:bg-white dark:focus:bg-slate-800 focus:border-[#000065] focus:ring-2 focus:ring-[#000065]/12 dark:focus:border-[#D99B26]'
                }`}
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => onSearchChange?.('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#000065] dark:hover:text-white p-0.5 transition-colors cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : (
                <kbd className="hidden lg:inline-flex items-center justify-center absolute right-2.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-400 bg-white dark:bg-slate-900 border border-[#DFE5F2] dark:border-slate-700 rounded pointer-events-none">
                  /
                </kbd>
              )}
            </div>

            {/* Notification Bell with Unread Counter */}
            <div ref={notifRef} className="relative">
              <button
                type="button"
                onClick={() => setNotifPopoverOpen((o) => !o)}
                aria-label="Notifications"
                title="Notifications"
                className="relative w-9 h-9 rounded-lg bg-white dark:bg-slate-800 border border-[#DFE5F2] dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-[#000065] dark:hover:text-white hover:bg-[#EEF1FA] dark:hover:bg-slate-700/80 hover:border-[#000065]/30 transition-all duration-150 flex items-center justify-center cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                {bellUnreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-[#D99B26] text-[#000065] text-[10px] font-bold flex items-center justify-center tabular-nums ring-2 ring-white dark:ring-slate-900">
                    {bellUnreadCount > 9 ? '9+' : bellUnreadCount}
                  </span>
                )}
              </button>

              {notifPopoverOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 max-w-[90vw] bg-white dark:bg-slate-900 border border-[#DFE5F2] dark:border-slate-800 rounded-xl shadow-[0_18px_40px_-14px_rgba(0,0,101,0.22)] z-50 overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#DFE5F2] dark:border-slate-800 bg-[#F8FAFE] dark:bg-slate-900 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-display text-xs font-bold text-[#000065] dark:text-white">
                        {canAccessRestrictedWorkflow ? 'Firm & Workflow Notifications' : 'Court & Matter Notifications'}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {bellUnreadCount} unread · {activeNotificationRules.hearingLeadDays}d lead window
                        {activeNotificationRules.branchScopedAlerts ? ` · ${activeBranchLabel}` : ' · All branches'}
                      </p>
                    </div>
                    {activeNotificationRules.allowMarkAllRead && bellUnreadCount > 0 && (
                      <button
                        type="button"
                        onClick={markAllUnifiedNotificationsRead}
                        className="text-[11px] font-semibold text-[#000065] dark:text-[#D99B26] hover:underline cursor-pointer shrink-0"
                      >
                        Mark all read
                      </button>
                    )}
                  </div>

                  <div className="max-h-80 overflow-y-auto divide-y divide-[#E2E8F0]/70 dark:divide-slate-800">
                    {unifiedNotifications.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                        No notifications matching active rules for {activeBranchLabel}.
                      </div>
                    ) : (
                      unifiedNotifications.slice(0, 10).map((item) => (
                        <div
                          key={item.id}
                          className={`px-4 py-3 hover:bg-[#F4F6F9] dark:hover:bg-slate-800/60 transition space-y-1 ${
                            item.unread ? 'bg-[#FBF5E8]/60 dark:bg-[#000065]/40' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <button
                              type="button"
                              onClick={() => handleOpenUnifiedNotification(item)}
                              className="font-mono font-semibold text-[#000065] dark:text-white inline-flex items-center gap-1.5 min-w-0 truncate cursor-pointer text-left"
                            >
                              {item.unread && (
                                <span className="w-2 h-2 rounded-full bg-[#D99B26] shrink-0" />
                              )}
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
                            <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                              {item.title}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {item.subtitle}
                            </p>
                            <p className="text-xs text-slate-700 dark:text-slate-300 line-clamp-2">
                              {item.body}
                            </p>
                          </button>

                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <span className="text-[10px] text-slate-400 tabular-nums">
                              {getCategoryLabel(item.category)} · {item.timestampLabel}
                            </span>
                            {item.unread && (
                              <button
                                type="button"
                                onClick={() => markUnifiedNotificationRead(item)}
                                className="text-[10px] font-semibold text-[#000065] dark:text-[#D99B26] hover:underline cursor-pointer shrink-0"
                              >
                                Mark read
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="px-4 py-2.5 border-t border-[#E2E8F0] dark:border-slate-800 bg-[#F4F6F9] dark:bg-slate-800/40 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab('announcements');
                          setNotifPopoverOpen(false);
                        }}
                        className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#000065] dark:hover:text-white cursor-pointer"
                      >
                        Announcements
                      </button>
                      {canAccessRestrictedWorkflow && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTab('cash_requisitions');
                            setNotifPopoverOpen(false);
                          }}
                          className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#000065] dark:hover:text-white cursor-pointer"
                        >
                          Requisitions
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTab('settings');
                            setNotifPopoverOpen(false);
                          }}
                          className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#000065] dark:hover:text-white cursor-pointer"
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
                      className="text-xs font-semibold text-[#000065] dark:text-[#D99B26] hover:underline cursor-pointer"
                    >
                      Calendar &amp; Deadlines →
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Logged-in User Display */}
            <div
              className="h-9 pl-1.5 pr-3 rounded-lg bg-[#F5F7FB] hover:bg-[#EEF1FA] dark:bg-slate-800 dark:hover:bg-slate-700/80 border border-[#DFE5F2] hover:border-[#000065]/25 dark:border-slate-700 transition-colors duration-150 inline-flex items-center gap-2 shrink-0 max-w-[210px] sm:max-w-[240px]"
              title={`${effectiveUser?.name || 'Firm Staff'}${effectiveUser?.roleTitle || effectiveUser?.role ? ` · ${effectiveUser?.roleTitle || effectiveUser?.role}` : ''}`}
            >
              <div className="w-6 h-6 rounded-md bg-gradient-to-br from-[#000065] to-[#121285] text-[#E8C06B] text-[10px] font-display font-bold flex items-center justify-center shrink-0">
                {getUserInitials(effectiveUser?.name)}
              </div>
              <div className="min-w-0 leading-tight">
                <p className="font-display text-xs font-bold text-[#000065] dark:text-white truncate">
                  {effectiveUser?.name || 'Firm Staff'}
                </p>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate hidden sm:block">
                  {effectiveUser?.roleTitle || effectiveUser?.role || 'Legal Staff'}
                </p>
              </div>
            </div>
          </div>
        </header>

        {/* Mobile Global Search Bar (< sm screens) */}
        <div className="sm:hidden px-4 py-2.5 bg-white dark:bg-slate-900 border-b border-[#DFE5F2] dark:border-slate-800 no-print">
          <div className="relative">
            <Search
              className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none ${
                searchQuery ? 'text-[#D99B26]' : 'text-slate-400'
              }`}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange?.(e.target.value)}
              placeholder="Search Case ID, client, branch code..."
              aria-label="Global search across Case ID, client names, and branch codes"
              className="w-full h-9 pl-9 pr-8 text-xs bg-[#F5F7FB] dark:bg-slate-800 border border-[#DFE5F2] dark:border-slate-700 rounded-lg text-[#0F1336] dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-[#000065] focus:ring-2 focus:ring-[#000065]/12 transition-all duration-150"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange?.('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#000065] dark:hover:text-white p-0.5 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Main Viewport Canvas */}
        <main className="flex-1 min-w-0 bg-[#F5F7FB] dark:bg-slate-950 print:bg-white">
          <div className="w-full max-w-[1440px] mx-auto p-4 sm:p-6 space-y-6 pb-24 lg:pb-8 print:p-0">
            {children}
          </div>
        </main>
      </div>

      {/* Persistent Latest Unread Notification Popup — governed by System Settings Notification Rules */}
      {activeNotificationRules.persistentUnreadPopup && latestUnreadNotification && (
        <aside
          role="alert"
          aria-live="polite"
          className="fixed bottom-20 left-3 right-3 sm:left-auto sm:bottom-5 sm:right-5 sm:w-[396px] z-40 no-print bg-white dark:bg-slate-900 border border-[#000065]/20 dark:border-slate-700 rounded-xl shadow-[0_20px_45px_-14px_rgba(0,0,101,0.28)] overflow-hidden"
        >
          {/* Firm Navy Header Bar */}
          <div className="bg-gradient-to-r from-[#000065] to-[#121285] border-b border-[#D99B26]/35 text-white px-4 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="w-3.5 h-3.5 text-[#E8C06B] shrink-0" />
              <span className="font-display text-xs font-bold tracking-tight truncate">
                Latest Unread · {getCategoryLabel(latestUnreadNotification.category)}
              </span>
            </div>
            <span className="px-2 py-0.5 rounded bg-white/12 text-[#F5D28B] text-[10px] font-semibold tabular-nums shrink-0">
              {bellUnreadCount > 1 ? `1 of ${bellUnreadCount} unread` : '1 unread'}
            </span>
          </div>

          {/* Notification Body */}
          <div className="px-4 py-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-xs font-bold text-[#000065] dark:text-white truncate">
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

            <p className="text-xs font-semibold text-[#000065] dark:text-white leading-snug">
              {latestUnreadNotification.title}
            </p>

            <p className="text-[11px] text-slate-600 dark:text-slate-300">
              {latestUnreadNotification.subtitle}
            </p>

            <div className="bg-[#F5F7FB] dark:bg-slate-800/70 border border-[#DFE5F2] dark:border-slate-700/80 rounded-lg px-3 py-2 text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
              {latestUnreadNotification.body}
            </div>

            <p className="text-[11px] text-slate-400 tabular-nums">
              {latestUnreadNotification.timestampLabel}
            </p>
          </div>

          {/* Footer Actions */}
          <div className="px-4 py-2.5 bg-[#F8FAFE] dark:bg-slate-800/60 border-t border-[#DFE5F2] dark:border-slate-800 flex items-center justify-between gap-2">
            {activeNotificationRules.allowMarkAllRead && bellUnreadCount > 1 ? (
              <button
                type="button"
                onClick={markAllUnifiedNotificationsRead}
                className="text-[11px] font-semibold text-slate-500 hover:text-[#000065] dark:text-slate-400 dark:hover:text-[#D99B26] transition-colors cursor-pointer"
              >
                Mark all read
              </button>
            ) : (
              <span className="text-[10px] text-slate-400">Remains visible until read</span>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => markUnifiedNotificationRead(latestUnreadNotification)}
                className="h-8 px-2.5 rounded-lg border border-[#DFE5F2] dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-[#EEF1FA] hover:border-[#000065]/30 dark:hover:bg-slate-800 text-[#000065] dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1 transition-all duration-150 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5 text-[#D99B26]" />
                <span>Mark Read</span>
              </button>
              <button
                type="button"
                onClick={() => handleOpenUnifiedNotification(latestUnreadNotification)}
                className="h-8 px-3 rounded-lg bg-[#000065] hover:bg-[#121285] active:bg-[#00004A] text-white text-xs font-semibold inline-flex items-center gap-1 shadow-[0_2px_8px_rgba(0,0,101,0.2)] hover:shadow-[0_4px_12px_rgba(0,0,101,0.3)] transition-all duration-150 cursor-pointer"
              >
                <span>{activeNotificationRules.markReadOnOpen ? 'Open & Read' : 'Open'}</span>
                <ArrowRight className="w-3.5 h-3.5 text-[#E8C06B]" />
              </button>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
};

export default DashboardLayout;
