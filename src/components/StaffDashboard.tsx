import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useApp } from '../context/AppContext';
import { getEffectiveUser, isManagingPartnerUser } from '../lib/supabase';
import {
  isSuperAdminUser,
  canAccessHrManagement,
  canAccessApprovalsNav,
  canApproveCashRequisitions,
  canAccessRestrictedWorkflowNav,
  canAccessCashRequisitionsNav,
  isFinanceAssistantUser,
  submitLeaveRequest,
} from '../lib/hrSupabase';
import {
  pb,
  isValidPocketBaseId,
  escapePbFilterValue,
  safePbGetFullList,
  safePbCreate,
} from '../lib/pocketbase';
import { StaffOnLeaveCard } from './StaffOnLeaveCard';
import { MortgageService } from '../services/mortgageService';
import { showCleanMessage } from '../utils/notification';
import {
  emitStaffBirthdaysUpdated,
  STAFF_BIRTHDAYS_UPDATED_EVENT,
} from '../utils/birthdayAlerts';
import {
  computeEatBirthdayStatus,
  computeUpcomingStaffBirthdaysWithinDays,
  getEatDateParts,
  type UpcomingWindowBirthdayRecord,
} from '../utils/monthlyBirthdayCache';
import { UPCOMING_BIRTHDAYS_WINDOW_DAYS } from '../utils/dob';
import {
  getCurrentEatYear,
  LEAVE_TYPES_UPDATED_EVENT,
  loadInitialLeaveAllocations,
  loadLeaveBalanceAdjustments,
  loadLeaveTypes,
  loadLeaveYearSnapshots,
  readCachedLeaveTypes,
  readCachedLeaveYearSnapshots,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
} from '../utils/leavePolicy';
import {
  loadUnifiedDirectory,
  readCachedUnifiedDirectory,
  type UnifiedStaffMember,
} from '../lib/staffDirectory';
import {
  checkActiveLeaveRequestRestriction,
  LEAVE_WORKFLOW_UPDATED_EVENT,
  normalizeLeaveRecord,
  submitLeaveWorkflowSubmission,
} from '../lib/leaveWorkflow';
import {
  ProgressiveLeaveRequestModal,
  type ProgressiveLeaveSubmitPayload,
} from './leave/ProgressiveLeaveRequestModal';
import {
  STAFF_EMPLOYEES_UPDATED_EVENT,
  resolveSafeFullName,
} from '../lib/staffEmployeeLink';
import {
  dedupeBranches,
  getBranchCode,
  getBranchStationKey,
  getCaseMatchDimensions,
  matchesBranchGlobalSearch,
  matchesCaseGlobalSearch,
  matchesMortgageGlobalSearch,
  resolveBranchForRecord,
} from '../utils/globalSearch';
import {
  getCaseHearingDateRaw,
  parseHearingDate,
  selectUpcomingCases,
  UPCOMING_CASES_LIMIT,
} from '../utils/upcomingCases';
import { resolveRoleDisplayTitle, type CaseItem, type PleadingDocument, type ProgressiveNote } from '../types';
import {
  createRequisitionInPocketBase,
  hasRequisitionSuperAdminParityAccess,
  loadLocalRequisitions,
  saveLocalRequisitions,
  type CashRequisitionItem,
  type CreateCashRequisitionInput,
} from '../lib/cashRequisitionStore';
import MkERequisitionForm from './requisition/MkERequisitionForm';
import {
  fetchAnnouncementsFromSupabase,
  formatAnnouncementTimestamp,
  loadLocalAnnouncements,
  subscribeToAnnouncements,
  type FirmAnnouncement,
} from '../lib/announcementsStore';
import {
  Search,
  Building2,
  Plus,
  FolderClock,
  Award,
  ClipboardList,
  Megaphone,
  Pin,
  Cake,
  Send,
  Calendar,
  MapPin,
  X,
  ArrowUpRight,
  ArrowRight,
  Loader2,
  Upload,
  FileText,
  CalendarDays,
  Landmark,
  Zap,
  Banknote,
  ChevronLeft,
  ChevronRight,
  Compass,
  FolderOpen,
  BookOpen,
  Activity,
  Users,
  Briefcase,
  Scale,
  MessageSquare,
} from 'lucide-react';

export type TaskStatus = 'Todo' | 'In Progress' | 'Completed';
export type TaskPriority = 'URGENT' | 'HIGH' | 'MEDIUM';

export interface StaffWorkflowTask {
  id: string;
  priority: TaskPriority;
  title: string;
  caseCode: string;
  assignee: string;
  dueDate: string;
  status: TaskStatus;
  branchScope?: string;
}

export interface DashboardNotice {
  id: string;
  pinned?: boolean;
  category: string;
  title: string;
  body: string;
  issuer: string;
  date: string;
  branchScope: string;
}

export interface BirthdayCelebrant {
  id: string;
  name: string;
  role: string;
  dateLabel: string;
  isToday?: boolean;
  isWithinThreeDays?: boolean;
  isUuid?: boolean;
  wishes: Array<{ id: string; sender: string; message: string; createdAt: string }>;
}

export interface StaffDashboardProps {
  currentUser?: any;
  /** Controlled props passed from DashboardLayout so header & dashboard stay in sync */
  searchQuery?: string;
  onSearchChange?: (q: string) => void;
  activeBranchId?: string;
  activeBranchLabel?: string;
  branchOptions?: Array<{ id: string; name: string }>;
  onBranchChange?: (branchId: string) => void;
  pendingApprovalsCount?: number;
  hasAssignedApprovals?: boolean;
  onOpenNewCase?: () => void;
  onOpenLitigationForm?: () => void;
  onOpenApprovals?: () => void;
  onOpenCashRequisitions?: () => void;
  onCreateCashRequisition?: (
    input: CreateCashRequisitionInput
  ) => Promise<CashRequisitionItem | null> | CashRequisitionItem | null;
  onOpenDocuments?: () => void;
  onOpenCases?: () => void;
  onOpenWorkload?: () => void;
  onOpenHearings?: () => void;
  onOpenHrModule?: () => void;
  /** Hide internal sticky header when already rendered by DashboardLayout */
  hideTopHeader?: boolean;
}

type CaseFilterTab = 'Litigation' | 'Mortgages';
type QuickModalType = 'requisition' | 'document' | 'note' | 'leave' | null;

// PocketBase ID validation provided via isValidPocketBaseId
const TASKS_STORAGE_KEY = 'mk_staff_dashboard_tasks_v1';
const LOCAL_WISHES_STORAGE_KEY = 'mk_staff_dashboard_wishes_v1';
const LOCAL_HR_OVERRIDES_KEY = 'mk_hr_employee_overrides_v1';
const LOCAL_LEAVE_REQUESTS_KEY = 'mk_clio_quick_leave_requests_v1';

const DEFAULT_BRANCH_OPTIONS = [
  { id: 'all', name: 'All Firm Branches' },
  { id: 'kla-hq', name: 'Kampala Central (Head Office)' },
  { id: 'fpt', name: 'Fort Portal Branch' },
  { id: 'mbr', name: 'Mbarara Branch' },
  { id: 'msk', name: 'Masaka Branch' },
  { id: 'jnj', name: 'Jinja Branch' },
  { id: 'msd', name: 'Masindi Branch' },
  { id: 'glu', name: 'Gulu Branch' },
];

const DEFAULT_TASKS: StaffWorkflowTask[] = [];

function getInitials(name?: string | null): string {
  const parts = String(name || 'MK')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return (parts[0] || 'MK').slice(0, 2).toUpperCase();
}

function getNextTaskStatus(current: TaskStatus): TaskStatus {
  if (current === 'Todo') return 'In Progress';
  if (current === 'In Progress') return 'Completed';
  return 'Todo';
}

function formatBirthdayDate(dob?: string | null): {
  label: string;
  isToday: boolean;
  isWithinThreeDays: boolean;
  daysUntil: number;
} {
  const status = computeEatBirthdayStatus(dob, UPCOMING_BIRTHDAYS_WINDOW_DAYS);
  return {
    label: status.label,
    isToday: status.isToday,
    isWithinThreeDays: status.daysUntil >= 0 && status.daysUntil <= 3,
    daysUntil: status.daysUntil,
  };
}

function readLocalWishes(): Record<string, Array<{ id: string; sender: string; message: string; createdAt: string }>> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LOCAL_WISHES_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveLocalWish(
  celebrantId: string,
  wish: { id: string; sender: string; message: string; createdAt: string }
): void {
  if (typeof window === 'undefined') return;
  try {
    const map = readLocalWishes();
    map[celebrantId] = [...(map[celebrantId] || []), wish];
    window.localStorage.setItem(LOCAL_WISHES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function classifyCasePractice(c: CaseItem): 'Litigation' | 'Corporate' | 'Mortgages' {
  const haystack = `${c.case_type || ''} ${c.division || ''} ${c.title || ''} ${c.subject_matter || ''}`.toLowerCase();
  if (
    haystack.includes('mortgage') ||
    haystack.includes('debenture') ||
    haystack.includes('perfection') ||
    haystack.includes('title deed')
  ) {
    return 'Mortgages';
  }
  if (
    haystack.includes('corporate') ||
    haystack.includes('commercial') ||
    haystack.includes('tax') ||
    haystack.includes('arbitration') ||
    haystack.includes('contract') ||
    haystack.includes('advisory') ||
    haystack.includes('company')
  ) {
    return 'Corporate';
  }
  return 'Litigation';
}

function isCaseClosed(c: CaseItem): boolean {
  const s = String(c.status || 'Active').trim().toLowerCase();
  const stage = String(c.stage || '').trim().toLowerCase();
  return (
    s === 'closed' ||
    s === 'concluded' ||
    s === 'archived' ||
    s === 'disposed' ||
    s === 'completed' ||
    s.includes('closed') ||
    s.includes('concluded') ||
    s.includes('disposed') ||
    s.includes('judgment') ||
    stage.includes('disposed') ||
    stage.includes('closed') ||
    stage.includes('concluded') ||
    Boolean(c.year_of_closure)
  );
}

function normalizeCaseDisposition(value?: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function isCaseClosedByClient(c: CaseItem): boolean {
  const candidates = [
    c.closure_reason,
    (c as any).closureReason,
    c.status,
  ].map(normalizeCaseDisposition);
  return candidates.some(
    (text) => text === 'closed by client' || text.includes('closed by client')
  );
}

function isCaseInactive(c: CaseItem): boolean {
  const s = String(c.status || 'Active').trim().toLowerCase();
  const explicitInactiveFlag = (c as any).is_active === false || (c as any).isActive === false;
  return (
    explicitInactiveFlag ||
    s.includes('inactive') ||
    s.includes('innactive') ||
    s.includes('dormant') ||
    s.includes('on_hold') ||
    s.includes('on hold') ||
    s.includes('on-hold') ||
    s.includes('paused') ||
    s.includes('stayed') ||
    s.includes('suspended') ||
    s.includes('abeyance')
  );
}

function isCaseAtExecution(c: CaseItem): boolean {
  const s = normalizeCaseDisposition(c.status);
  return s === 'at execution' || s.includes('at execution') || s === 'execution' || s.includes('execution');
}

function matchesBranchRecord(
  recordBranchId?: string | null,
  recordBranchName?: string | null,
  branchId?: string,
  branchName?: string,
  branchCity?: string
): boolean {
  const normalizedTargetId = String(branchId || '').trim().toLowerCase();
  const targetCity = String(branchCity || '').trim().toLowerCase();
  const targetName = String(branchName || '').trim().toLowerCase();
  const bId = String(recordBranchId || '').trim().toLowerCase();
  const bName = String(recordBranchName || '').trim().toLowerCase();

  return (
    (bId !== '' && normalizedTargetId !== '' && bId === normalizedTargetId) ||
    (targetCity !== '' && (bName.includes(targetCity) || bId.includes(targetCity))) ||
    (targetName !== '' &&
      bName !== '' &&
      (bName.includes(targetName) || (bName.length >= 3 && targetName.includes(bName))))
  );
}

export const StaffDashboard: React.FC<StaffDashboardProps> = ({
  currentUser: propUser,
  searchQuery: controlledSearch,
  onSearchChange,
  activeBranchId: controlledBranchId,
  activeBranchLabel: controlledBranchLabel,
  branchOptions: controlledBranchOptions,
  onBranchChange,
  pendingApprovalsCount = 0,
  hasAssignedApprovals = false,
  onOpenNewCase,
  onOpenApprovals,
  onOpenCashRequisitions,
  onCreateCashRequisition,
  onOpenDocuments,
  onOpenCases,
  onOpenWorkload,
  onOpenHearings,
  onOpenHrModule,
  hideTopHeader = false,
}) => {
  const {
    cases,
    hearings,
    documents,
    branches,
    availableUsers,
    auditLogs,
    currentUser: ctxUser,
    selectedBranchFilter,
    setSelectedBranchFilter,
    setActiveTab,
    setIsNewCaseModalOpen,
    setSelectedCase,
    addDocument,
    addProgressiveNote,
    systemSettings,
    userPermissions,
  } = useApp();

  const effectiveUser = useMemo(() => getEffectiveUser(propUser || ctxUser), [propUser, ctxUser]);
  const isSuperAdmin = isSuperAdminUser(effectiveUser);
  const isManagingPartnerRole = isManagingPartnerUser(effectiveUser);
  const canCreateNewCase = Boolean(userPermissions?.canCreateCases && !isManagingPartnerRole);
  const isOnlyFinanceAssistant = isFinanceAssistantUser(effectiveUser);
  const canAccessHr = canAccessHrManagement(effectiveUser);
  const pbAuthRecord = (pb?.authStore?.record as Record<string, any> | null) || null;
  const showApprovalsNav = useMemo(
    () =>
      Boolean(
        isSuperAdmin ||
          isManagingPartnerRole ||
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
          )
      ),
    [isSuperAdmin, isManagingPartnerRole, effectiveUser, pbAuthRecord, availableUsers]
  );
  const canAccessApprovals =
    canAccessApprovalsNav(effectiveUser) ||
    canApproveCashRequisitions(effectiveUser) ||
    Boolean(hasAssignedApprovals);
  const canAccessRestrictedWorkflow = canAccessRestrictedWorkflowNav(effectiveUser);
  const canAccessCashRequisitions = canAccessCashRequisitionsNav(effectiveUser);

  // Local fallback when StaffDashboard is mounted standalone outside DashboardLayout
  const [internalSearch, setInternalSearch] = useState('');
  const searchQuery = controlledSearch !== undefined ? controlledSearch : internalSearch;
  const handleSearchChange = onSearchChange || setInternalSearch;

  const [activeCaseFilter, setActiveCaseFilter] = useState<CaseFilterTab>('Litigation');
  const [branchModuleTab, setBranchModuleTab] = useState<'branches' | 'activity'>('branches');
  const [slot7Tab, setSlot7Tab] = useState<'upcoming' | 'documents'>('upcoming');
  const [activeModal, setActiveModal] = useState<QuickModalType>(null);
  const [mortgages, setMortgages] = useState<any[]>(() =>
    MortgageService.getCachedMortgagesSnapshot(propUser || ctxUser)
  );
  const [leaveRefreshKey, setLeaveRefreshKey] = useState<number>(0);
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

  const resolvedBranchOptions = useMemo(() => {
    if (controlledBranchOptions && controlledBranchOptions.length > 0) return controlledBranchOptions;
    if (Array.isArray(branches) && branches.length > 0) {
      return [
        { id: 'all', name: 'All Firm Branches' },
        ...dedupeBranches(branches).map(({ primary }) => ({ id: primary.id, name: primary.name })),
      ];
    }
    return DEFAULT_BRANCH_OPTIONS;
  }, [controlledBranchOptions, branches]);

  const activeBranchId = controlledBranchId !== undefined ? controlledBranchId : selectedBranchFilter || 'all';
  const activeBranchLabel = useMemo(() => {
    if (controlledBranchLabel) return controlledBranchLabel;
    const found = resolvedBranchOptions.find((b) => b.id === activeBranchId);
    if (found && found.id !== 'all') return found.name;
    return effectiveUser?.branchName || 'All Firm Branches';
  }, [controlledBranchLabel, resolvedBranchOptions, activeBranchId, effectiveUser?.branchName]);

  useEffect(() => {
    let mounted = true;
    MortgageService.fetchAllMortgages(effectiveUser, {
      branchId: activeBranchId,
      branchName: activeBranchLabel,
    })
      .then((records) => {
        if (!mounted) return;
        setMortgages((records || []).filter(Boolean));
      })
      .catch(() => {
        if (mounted) setMortgages([]);
      });
    return () => {
      mounted = false;
    };
  }, [
    effectiveUser?.id,
    effectiveUser?.email,
    effectiveUser?.roleId,
    effectiveUser?.isSuperAdmin,
    activeBranchId,
    activeBranchLabel,
  ]);

  const handleBranchSelect = (branchId: string) => {
    if (onBranchChange) onBranchChange(branchId);
    else setSelectedBranchFilter(branchId);
  };

  // Branch-scoped live cases
  const branchScopedCases = useMemo(() => {
    const normalizedBranchId = String(activeBranchId || '').trim().toLowerCase();
    if (
      !normalizedBranchId ||
      normalizedBranchId === 'all' ||
      normalizedBranchId === 'all firm branches' ||
      normalizedBranchId === '(all firm branches)'
    ) {
      return cases;
    }

    const targetBranch = branches.find((b) => b.id.toLowerCase() === normalizedBranchId);
    return cases.filter((c) =>
      matchesBranchRecord(
        c.branchId,
        c.branch || c.branchName,
        normalizedBranchId,
        targetBranch?.name || activeBranchLabel,
        targetBranch?.city
      )
    );
  }, [cases, activeBranchId, branches, activeBranchLabel]);

  // Branch-scoped mortgages
  const branchScopedMortgages = useMemo(() => {
    const normalizedBranchId = String(activeBranchId || '').trim().toLowerCase();
    if (!normalizedBranchId || normalizedBranchId === 'all' || normalizedBranchId === 'all firm branches') {
      return mortgages;
    }
    const targetBranch = branches.find((b) => b.id.toLowerCase() === normalizedBranchId);
    return mortgages.filter((m) =>
      matchesBranchRecord(
        m.branch_id,
        m.firm_branch_station || m.branch_name || m.bank_branch_station,
        normalizedBranchId,
        targetBranch?.name || activeBranchLabel,
        targetBranch?.city
      )
    );
  }, [mortgages, activeBranchId, branches, activeBranchLabel]);

  const trimmedSearchQuery = searchQuery.trim();
  const isGlobalSearchActive = Boolean(trimmedSearchQuery);

  // Live global search across Case ID, client names, and branch codes
  const searchMatchedCases = useMemo(() => {
    if (!isGlobalSearchActive) return branchScopedCases;
    return cases.filter((c) => matchesCaseGlobalSearch(c, trimmedSearchQuery, branches));
  }, [isGlobalSearchActive, branchScopedCases, cases, trimmedSearchQuery, branches]);

  const searchMatchedMortgages = useMemo(() => {
    if (!isGlobalSearchActive) return branchScopedMortgages;
    return mortgages.filter((m) => matchesMortgageGlobalSearch(m, trimmedSearchQuery, branches));
  }, [isGlobalSearchActive, branchScopedMortgages, mortgages, trimmedSearchQuery, branches]);

  // Branch-scoped and search-matched real Vault / Registry documents
  const branchScopedDocuments = useMemo(() => {
    if (!Array.isArray(documents) || documents.length === 0) return [];
    const normalizedBranchId = String(activeBranchId || '').trim().toLowerCase();
    if (
      !normalizedBranchId ||
      normalizedBranchId === 'all' ||
      normalizedBranchId === 'all firm branches' ||
      normalizedBranchId === '(all firm branches)'
    ) {
      return documents;
    }

    const targetBranch = branches.find((b) => b.id.toLowerCase() === normalizedBranchId);
    const branchCaseIds = new Set(branchScopedCases.map((c) => c.id));
    const caseById = new Map(cases.map((c) => [c.id, c]));

    return documents.filter((doc) => {
      if (doc.caseId && branchCaseIds.has(doc.caseId)) return true;
      const linkedCase = doc.caseId ? caseById.get(doc.caseId) : undefined;
      const docBranchId = doc.branchId || linkedCase?.branchId;
      const docBranchName = doc.branchName || linkedCase?.branch || linkedCase?.branchName;
      if (!docBranchId && !docBranchName) return false;
      return matchesBranchRecord(
        docBranchId,
        docBranchName,
        normalizedBranchId,
        targetBranch?.name || activeBranchLabel,
        targetBranch?.city
      );
    });
  }, [documents, activeBranchId, activeBranchLabel, branches, branchScopedCases, cases]);

  const searchMatchedDocuments = useMemo(() => {
    if (!isGlobalSearchActive) return branchScopedDocuments;
    const q = trimmedSearchQuery.toLowerCase();
    const matchedCaseIds = new Set(searchMatchedCases.map((c) => c.id));
    return documents.filter((doc) => {
      if (doc.caseId && matchedCaseIds.has(doc.caseId)) return true;
      return (
        String(doc.title || '').toLowerCase().includes(q) ||
        String(doc.suitNumber || '').toLowerCase().includes(q) ||
        String(doc.documentType || '').toLowerCase().includes(q) ||
        String(doc.filedBy || '').toLowerCase().includes(q) ||
        String(doc.summary || '').toLowerCase().includes(q)
      );
    });
  }, [isGlobalSearchActive, branchScopedDocuments, documents, trimmedSearchQuery, searchMatchedCases]);

  // Live KPI metrics for the 4 Signed-In Branch Stat Blocks (dynamically reflects global search as user types)
  const kpiMetrics = useMemo(() => {
    let pendingCount = 0;
    let activePendingCount = 0;
    let inactivePendingCount = 0;
    let atExecutionPendingCount = 0;
    let accomplishedCount = 0;
    let concludedCount = 0;
    let closedCount = 0;

    searchMatchedCases.forEach((c) => {
      if (isCaseClosed(c)) {
        accomplishedCount += 1;
        if (isCaseClosedByClient(c)) closedCount += 1;
        else concludedCount += 1;
      } else {
        pendingCount += 1;
        if (isCaseAtExecution(c)) atExecutionPendingCount += 1;
        else if (isCaseInactive(c)) inactivePendingCount += 1;
        else activePendingCount += 1;
      }
    });

    const vaultCustodyCount = searchMatchedDocuments.length;

    return {
      pendingCases: pendingCount,
      activePendingCases: activePendingCount,
      inactivePendingCases: inactivePendingCount,
      atExecutionPendingCases: atExecutionPendingCount,
      accomplishedCases: accomplishedCount,
      concludedCases: concludedCount,
      closedCases: closedCount,
      vaultCustody: vaultCustodyCount,
      approvals: pendingApprovalsCount,
      mortgagesCount: searchMatchedMortgages.length,
    };
  }, [
    searchMatchedCases,
    searchMatchedDocuments.length,
    searchMatchedMortgages.length,
    pendingApprovalsCount,
  ]);

  // Branch Case Blocks (deduplicated per station, excluding the signed-in user's branch which is already represented in the 4 main stat blocks)
  const branchCaseBlocks = useMemo(() => {
    const rawSourceBranches =
      Array.isArray(branches) && branches.length > 0
        ? branches
        : DEFAULT_BRANCH_OPTIONS.filter((b) => b.id !== 'all').map((b) => ({
            id: b.id,
            name: b.name,
            city: b.name.replace(/\s*\(.*?\)\s*/g, '').replace(/\s*Branch\s*/gi, '').trim(),
            isHeadquarters: b.id === 'kla-hq',
          }));

    const dedupedBranches = dedupeBranches(rawSourceBranches);

    // Resolve signed-in user's home branch so it is excluded from Branch Case Blocks
    const userBranchId = String(effectiveUser?.branchId || '').trim().toLowerCase();
    const userBranchRecord = rawSourceBranches.find(
      (b) => b.id.toLowerCase() === userBranchId
    );
    const rawUserBranchName = String(
      userBranchRecord?.name || effectiveUser?.branchName || ''
    ).trim();
    const normalizedUserBranchName = rawUserBranchName.toLowerCase();
    const hasSpecificUserBranch =
      (Boolean(userBranchId) && userBranchId !== 'all') ||
      (Boolean(normalizedUserBranchName) &&
        normalizedUserBranchName !== 'all' &&
        !normalizedUserBranchName.includes('all firm'));

    const userStationKey = hasSpecificUserBranch
      ? getBranchStationKey(
          userBranchId !== 'all' ? userBranchId : undefined,
          rawUserBranchName,
          (userBranchRecord as any)?.city
        )
      : '';

    const otherBranches = hasSpecificUserBranch
      ? dedupedBranches.filter(({ primary: branch, mergedIds }) => {
          const matchesUserId =
            Boolean(userBranchId) &&
            userBranchId !== 'all' &&
            mergedIds.some((id) => id.toLowerCase() === userBranchId);
          const branchStationKey = getBranchStationKey(
            branch.id,
            branch.name,
            (branch as any).city
          );
          const matchesUserStation =
            Boolean(userStationKey) &&
            userStationKey !== 'all' &&
            branchStationKey === userStationKey;
          return !matchesUserId && !matchesUserStation;
        })
      : dedupedBranches;

    // Pre-bucket cases and mortgages once by canonical station key to avoid O(branches * records) scans
    const indexCasesByStation = (list: CaseItem[]) => {
      const map = new Map<string, CaseItem[]>();
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        const key = getBranchStationKey(c.branchId, c.branch || c.branchName);
        if (!key) continue;
        const bucket = map.get(key);
        if (bucket) bucket.push(c);
        else map.set(key, [c]);
      }
      return map;
    };

    const indexMortgagesByStation = (list: any[]) => {
      const map = new Map<string, number>();
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        const key = getBranchStationKey(
          m.branch_id,
          m.firm_branch_station || m.branch_name || m.bank_branch_station
        );
        if (!key) continue;
        map.set(key, (map.get(key) || 0) + 1);
      }
      return map;
    };

    const allCasesByStation = indexCasesByStation(cases);
    const matchedCasesByStation = isGlobalSearchActive
      ? indexCasesByStation(searchMatchedCases)
      : allCasesByStation;
    const allMortgagesByStation = indexMortgagesByStation(mortgages);
    const matchedMortgagesByStation = isGlobalSearchActive
      ? indexMortgagesByStation(searchMatchedMortgages)
      : allMortgagesByStation;

    const mapped = otherBranches.map(({ primary: branch, mergedIds, mergedNames }) => {
      const branchCity = (branch as any).city || branch.name;
      const branchCode = getBranchCode(branch.id, branch.name, branchCity);
      const stationKey = getBranchStationKey(branch.id, branch.name, branchCity);
      const branchDirectlyMatches = isGlobalSearchActive
        ? mergedIds.some((id) =>
            matchesBranchGlobalSearch({ id, name: branch.name, city: branchCity }, trimmedSearchQuery)
          ) ||
          mergedNames.some((name) =>
            matchesBranchGlobalSearch({ id: branch.id, name, city: branchCity }, trimmedSearchQuery)
          )
        : false;

      const caseBucketMap =
        isGlobalSearchActive && !branchDirectlyMatches ? matchedCasesByStation : allCasesByStation;
      const mortgageCountMap =
        isGlobalSearchActive && !branchDirectlyMatches ? matchedMortgagesByStation : allMortgagesByStation;

      const bCases = stationKey
        ? caseBucketMap.get(stationKey) || []
        : (isGlobalSearchActive && !branchDirectlyMatches ? searchMatchedCases : cases).filter((c) =>
            mergedIds.some((id) =>
              matchesBranchRecord(c.branchId, c.branch || c.branchName, id, branch.name, branchCity)
            )
          );

      let pending = 0;
      let active = 0;
      let inactive = 0;
      let accomplished = 0;

      for (let i = 0; i < bCases.length; i++) {
        const c = bCases[i];
        if (isCaseClosed(c)) {
          accomplished += 1;
        } else {
          pending += 1;
          if (isCaseInactive(c)) inactive += 1;
          else active += 1;
        }
      }

      const bMortgages = stationKey
        ? mortgageCountMap.get(stationKey) || 0
        : (isGlobalSearchActive && !branchDirectlyMatches ? searchMatchedMortgages : mortgages).filter((m) =>
            mergedIds.some((id) =>
              matchesBranchRecord(
                m.branch_id,
                m.firm_branch_station || m.branch_name || m.bank_branch_station,
                id,
                branch.name,
                branchCity
              )
            )
          ).length;

      return {
        id: branch.id,
        code: branchCode,
        name: branch.name,
        city: branchCity,
        isHeadquarters: Boolean((branch as any).isHeadquarters),
        total: bCases.length,
        pending,
        active,
        inactive,
        accomplished,
        mortgages: bMortgages,
        branchDirectlyMatches,
      };
    });

    if (!isGlobalSearchActive) return mapped;
    return mapped.filter(
      (b) => b.branchDirectlyMatches || b.total > 0 || b.mortgages > 0
    );
  }, [
    branches,
    cases,
    mortgages,
    searchMatchedCases,
    searchMatchedMortgages,
    isGlobalSearchActive,
    trimmedSearchQuery,
    effectiveUser?.branchId,
    effectiveUser?.branchName,
  ]);

  // Next-2-days Staff Birthdays & Wishes (derived in EAT from unified firm staff directory + fallback users)
  const [eatTodayKey, setEatTodayKey] = useState<string>(() => getEatDateParts().dateKey);
  const [birthdayRevision, setBirthdayRevision] = useState<number>(0);
  const [unifiedStaffDirectory, setUnifiedStaffDirectory] = useState<UnifiedStaffMember[]>(
    () => readCachedUnifiedDirectory() || []
  );
  const [dbWishesByCelebrant, setDbWishesByCelebrant] = useState<
    Record<string, Array<{ id: string; sender: string; message: string; createdAt: string }>>
  >({});
  const [activeWishId, setActiveWishId] = useState<string | null>(null);
  const [wishDraft, setWishDraft] = useState<string>('');
  const [sendingWishId, setSendingWishId] = useState<string | null>(null);

  const refreshBirthdayDirectory = useCallback(
    async (forceRefresh: boolean = false) => {
      try {
        const list = await loadUnifiedDirectory({
          forceRefresh,
          reconcile: false,
          fallbackUsers: availableUsers,
        });
        if (Array.isArray(list) && list.length > 0) {
          setUnifiedStaffDirectory(list);
        } else {
          const fallbackCached = readCachedUnifiedDirectory();
          if (Array.isArray(fallbackCached) && fallbackCached.length > 0) {
            setUnifiedStaffDirectory(fallbackCached);
          }
        }
        setBirthdayRevision((r) => r + 1);
      } catch {
        // Keep current cached directory + fallbackUsers without disrupting dashboard render
      }
    },
    [availableUsers]
  );

  const upcomingBirthdayRecords = useMemo<UpcomingWindowBirthdayRecord[]>(() => {
    // Re-evaluate whenever unified directory, cached directory, or EAT calendar day changes
    void eatTodayKey;
    void birthdayRevision;
    const cachedUnified = readCachedUnifiedDirectory();
    const effectiveUnifiedStaff =
      unifiedStaffDirectory.length > 0 ? unifiedStaffDirectory : cachedUnified;
    return computeUpcomingStaffBirthdaysWithinDays(
      {
        unifiedStaff: effectiveUnifiedStaff,
        fallbackUsers: availableUsers,
      },
      UPCOMING_BIRTHDAYS_WINDOW_DAYS
    );
  }, [unifiedStaffDirectory, availableUsers, eatTodayKey, birthdayRevision]);

  const celebrants = useMemo<BirthdayCelebrant[]>(() => {
    void birthdayRevision;
    const localWishesMap = readLocalWishes();
    return upcomingBirthdayRecords.map((member) => {
      const meta = formatBirthdayDate(member.dateOfBirth);
      const celebrantKeys = [member.id, member.employeeId, member.userId, member.email]
        .filter(Boolean)
        .map((k) => String(k).toLowerCase());

      const wishMap = new Map<string, { id: string; sender: string; message: string; createdAt: string }>();
      celebrantKeys.forEach((k) => {
        (dbWishesByCelebrant[k] || []).forEach((w) => wishMap.set(w.id, w));
        (localWishesMap[k] || []).forEach((w) => wishMap.set(w.id, w));
      });
      if (localWishesMap[member.id]) {
        localWishesMap[member.id].forEach((w) => wishMap.set(w.id, w));
      }

      return {
        id: member.id,
        name: member.fullName,
        role: member.role || 'Firm Staff',
        dateLabel: meta.label,
        isToday: meta.isToday,
        isWithinThreeDays: meta.isWithinThreeDays,
        isUuid: member.isUuid,
        wishes: Array.from(wishMap.values()),
      };
    });
  }, [upcomingBirthdayRecords, dbWishesByCelebrant, birthdayRevision]);

  const hasBirthdayToday = useMemo(
    () => celebrants.some((c) => c.isToday),
    [celebrants]
  );

  const displayedCelebrants = useMemo(
    () => (hasBirthdayToday ? celebrants.filter((c) => c.isToday) : celebrants),
    [celebrants, hasBirthdayToday]
  );

  const upcomingCelebrantIdsKey = useMemo(
    () => upcomingBirthdayRecords.map((r) => r.id).join(','),
    [upcomingBirthdayRecords]
  );

  // Silently hydrate persisted birthday wishes only when there is at least one celebrant in the next 2 days
  const loadBirthdayWishes = useCallback(
    async (options?: { skipCache?: boolean }) => {
      if (!upcomingCelebrantIdsKey) {
        setDbWishesByCelebrant({});
        return;
      }

      try {
        const currentYear = getEatDateParts().year;
        const wishesRes = await safePbGetFullList<any>('birthday_wishes', {
          sort: '-created',
          pageSize: 100,
          cacheTtlMs: 60000,
          skipCache: Boolean(options?.skipCache),
        });

        if (wishesRes.error || !Array.isArray(wishesRes.data)) return;

        const senderLookup = new Map<string, string>();
        upcomingBirthdayRecords.forEach((s) => {
          if (s.id) senderLookup.set(s.id.toLowerCase(), s.fullName);
          if (s.userId) senderLookup.set(s.userId.toLowerCase(), s.fullName);
          if (s.employeeId) senderLookup.set(s.employeeId.toLowerCase(), s.fullName);
          if (s.email) senderLookup.set(s.email.toLowerCase(), s.fullName);
        });
        availableUsers.forEach((u) => {
          if (u.id) senderLookup.set(u.id.toLowerCase(), u.name);
          if (u.email) senderLookup.set(u.email.toLowerCase(), u.name);
        });

        const grouped: Record<string, Array<{ id: string; sender: string; message: string; createdAt: string }>> = {};
        wishesRes.data.forEach((w: any) => {
          const wishYear = w.wish_year
            ? Number(w.wish_year)
            : w.created_at || w.created
            ? new Date(w.created_at || w.created).getFullYear()
            : currentYear;
          if (wishYear !== currentYear) return;
          const celebrantKey = String(w.celebrant_id || '').toLowerCase();
          if (!celebrantKey) return;
          const senderKey = String(w.sender_id || '').toLowerCase();
          const senderName = senderLookup.get(senderKey) || 'Colleague';
          if (!grouped[celebrantKey]) grouped[celebrantKey] = [];
          grouped[celebrantKey].push({
            id: w.id,
            sender: senderName,
            message: w.message,
            createdAt:
              w.created_at || w.created
                ? new Date(w.created_at || w.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : 'Just now',
          });
        });

        setDbWishesByCelebrant(grouped);
      } catch {
        // Keep local/memoized wishes without disrupting dashboard render
      }
    },
    [upcomingCelebrantIdsKey, upcomingBirthdayRecords, availableUsers]
  );

  useEffect(() => {
    void loadBirthdayWishes();
  }, [loadBirthdayWishes]);

  useEffect(() => {
    void refreshBirthdayDirectory(true);
  }, [refreshBirthdayDirectory, effectiveUser?.id]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleBirthdaysUpdated = () => {
      const cached = readCachedUnifiedDirectory();
      if (Array.isArray(cached) && cached.length > 0) {
        setUnifiedStaffDirectory(cached);
      }
      setBirthdayRevision((r) => r + 1);
      void refreshBirthdayDirectory(true);
      void loadBirthdayWishes({ skipCache: true });
    };

    const handleEmployeesUpdated = () => {
      const cached = readCachedUnifiedDirectory();
      if (Array.isArray(cached) && cached.length > 0) {
        setUnifiedStaffDirectory(cached);
      }
      setBirthdayRevision((r) => r + 1);
      void refreshBirthdayDirectory(true);
    };

    const checkDayRollover = () => {
      const nextKey = getEatDateParts().dateKey;
      setEatTodayKey((prev) => (prev === nextKey ? prev : nextKey));
    };

    const handleFocusRefresh = () => {
      checkDayRollover();
      void refreshBirthdayDirectory(true);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkDayRollover();
        void refreshBirthdayDirectory(true);
      }
    };

    const intervalId = window.setInterval(checkDayRollover, 15 * 60 * 1000);
    window.addEventListener(STAFF_BIRTHDAYS_UPDATED_EVENT, handleBirthdaysUpdated);
    window.addEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleEmployeesUpdated);
    window.addEventListener('focus', handleFocusRefresh);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener(STAFF_BIRTHDAYS_UPDATED_EVENT, handleBirthdaysUpdated);
      window.removeEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleEmployeesUpdated);
      window.removeEventListener('focus', handleFocusRefresh);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [loadBirthdayWishes, refreshBirthdayDirectory]);

  const handleSendBirthdayWish = async (celebrant: BirthdayCelebrant) => {
    const cleanMsg = wishDraft.trim();
    if (!cleanMsg) return;

    setSendingWishId(celebrant.id);
    const senderName = effectiveUser?.name || 'Colleague';
    const newWish = {
      id: `wish-${Date.now()}`,
      sender: senderName,
      message: cleanMsg,
      createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    try {
      let persistedToCloud = false;
      if (celebrant.isUuid) {
        const senderUuid: string | null =
          effectiveUser?.id && isValidPocketBaseId(String(effectiveUser.id))
            ? String(effectiveUser.id)
            : pb.authStore.record?.id || null;

        const { data: inserted, error } = await safePbCreate<any>('birthday_wishes', {
          celebrant_id: celebrant.id,
          sender_id: senderUuid,
          message: cleanMsg,
          wish_year: getEatDateParts().year,
        });

        if (!error) {
          persistedToCloud = true;
          if (inserted?.id) newWish.id = inserted.id;
        }
      }

      if (!persistedToCloud) {
        saveLocalWish(celebrant.id, newWish);
      }

      const key = celebrant.id.toLowerCase();
      setDbWishesByCelebrant((prev) => ({
        ...prev,
        [key]: [newWish, ...(prev[key] || [])],
      }));
      setBirthdayRevision((r) => r + 1);
      setWishDraft('');
      setActiveWishId(null);
      showCleanMessage(`Birthday wish sent to ${celebrant.name}!`, 'success');
      emitStaffBirthdaysUpdated();
    } catch {
      saveLocalWish(celebrant.id, newWish);
      setBirthdayRevision((r) => r + 1);
      setWishDraft('');
      setActiveWishId(null);
      showCleanMessage(`Birthday wish posted for ${celebrant.name}.`, 'success');
      emitStaffBirthdaysUpdated();
    } finally {
      setSendingWishId(null);
    }
  };

  // Upcoming Cases Table Rows — strictly derived from already-loaded cases using only the Hearing Date field
  // (excludes missing or past calendar dates in EAT, sorted ascending, capped to at most 3 rows)
  const upcomingCasesRows = useMemo(() => {
    const nearest = selectUpcomingCases(searchMatchedCases, {
      limit: UPCOMING_CASES_LIMIT,
      predicate: (c) => {
        if (isCaseClosed(c)) return false;
        const practice = classifyCasePractice(c);
        return activeCaseFilter === 'Mortgages'
          ? practice === 'Mortgages'
          : practice !== 'Mortgages';
      },
    });

    return nearest.map(({ caseItem: c, hearing }) => {
      const practice = classifyCasePractice(c);
      const primaryClient =
        c.clientName ||
        c.client ||
        (Array.isArray(c.parties) && c.parties.length > 0 ? c.parties[0].name : '') ||
        'Firm Client';
      const matchedBranch = resolveBranchForRecord(c.branchId, c.branch || c.branchName, branches);
      const branchCode = getBranchCode(
        c.branchId || matchedBranch?.id,
        c.branchName || c.branch || matchedBranch?.name,
        matchedBranch?.city
      );
      return {
        id: c.id,
        code: c.suitNumber || c.firmRefNumber || c.case_number || c.id || 'MK-MATTER',
        title: c.title || primaryClient,
        client: primaryClient,
        practice,
        practiceLabel: c.case_type || practice,
        branch: c.branchName || c.branch || matchedBranch?.name || activeBranchLabel,
        branchCode,
        stage: c.nextHearingPurpose || c.stage || c.status || 'Active',
        nextDateLabel: hearing.formatted,
        rawCase: c,
        isMortgage: practice === 'Mortgages',
      };
    });
  }, [searchMatchedCases, branches, activeCaseFilter, activeBranchLabel]);

  // Monthly Firm Diary Calendar (Firmwide upcoming cases across all branches grouped by EAT calendar day)
  const [diaryMonth, setDiaryMonth] = useState<{ year: number; month: number }>(() => {
    const [y, m] = eatTodayKey.split('-').map(Number);
    return { year: y || new Date().getFullYear(), month: (m ? m - 1 : new Date().getMonth()) };
  });
  const [selectedDiaryDateKey, setSelectedDiaryDateKey] = useState<string>(() => eatTodayKey);

  const firmwideUpcomingByDate = useMemo(() => {
    interface FirmDiaryEntry {
      id: string;
      dateKey: string;
      sortTs: number;
      code: string;
      title: string;
      client: string;
      branchCode: string;
      branchName: string;
      purpose: string;
      timeLabel: string;
      rawCase?: CaseItem;
      isMortgage: boolean;
    }

    const byDate = new Map<string, FirmDiaryEntry[]>();
    const seenCaseDateKeys = new Set<string>();
    const caseById = new Map<string, CaseItem>();
    cases.forEach((c) => {
      if (c?.id) caseById.set(c.id, c);
    });

    const pushEntry = (entry: FirmDiaryEntry) => {
      const bucket = byDate.get(entry.dateKey);
      if (bucket) bucket.push(entry);
      else byDate.set(entry.dateKey, [entry]);
    };

    // 1. Explicit firmwide court hearings from AppContext
    (hearings || []).forEach((h) => {
      if (!h?.hearingDate) return;
      const st = String(h.status || '').toLowerCase();
      if (st.includes('cancel') || st.includes('vacat')) return;

      const parsed = parseHearingDate(h.hearingDate);
      if (!parsed || parsed.dateKey < eatTodayKey) return;

      const matchedCase =
        (h.caseId ? caseById.get(h.caseId) : undefined) ||
        cases.find((c) => h.suitNumber && (c.suitNumber === h.suitNumber || c.case_number === h.suitNumber));
      if (matchedCase && isCaseClosed(matchedCase)) return;

      const dedupeId = matchedCase?.id || h.caseId || h.suitNumber || h.id;
      seenCaseDateKeys.add(`${dedupeId}_${parsed.dateKey}`);

      const matchedBranch = resolveBranchForRecord(
        h.branchId || matchedCase?.branchId,
        matchedCase?.branch || matchedCase?.branchName,
        branches
      );
      const branchCode = getBranchCode(
        h.branchId || matchedCase?.branchId || matchedBranch?.id,
        matchedCase?.branchName || matchedCase?.branch || matchedBranch?.name,
        matchedBranch?.city
      );
      const primaryClient =
        matchedCase?.clientName ||
        matchedCase?.client ||
        (Array.isArray(matchedCase?.parties) && matchedCase.parties.length > 0 ? matchedCase.parties[0].name : '') ||
        'Firm Client';
      const practice = matchedCase ? classifyCasePractice(matchedCase) : 'Litigation';

      pushEntry({
        id: `diary-h-${h.id}`,
        dateKey: parsed.dateKey,
        sortTs: parsed.sortTs,
        code: h.suitNumber || matchedCase?.suitNumber || matchedCase?.firmRefNumber || matchedCase?.case_number || 'MK-MATTER',
        title: h.caseTitle || matchedCase?.title || primaryClient,
        client: primaryClient,
        branchCode,
        branchName: matchedCase?.branchName || matchedCase?.branch || matchedBranch?.name || 'Firmwide',
        purpose: h.hearingPurpose || matchedCase?.nextHearingPurpose || 'Court Appearance',
        timeLabel: h.hearingTime || '',
        rawCase: matchedCase,
        isMortgage: practice === 'Mortgages',
      });
    });

    // 2. Direct case Hearing Date entries across all firmwide cases
    cases.forEach((c) => {
      if (!c || isCaseClosed(c)) return;
      const rawHearingDate = getCaseHearingDateRaw(c);
      if (!rawHearingDate) return;

      const parsed = parseHearingDate(rawHearingDate);
      if (!parsed || parsed.dateKey < eatTodayKey) return;
      if (seenCaseDateKeys.has(`${c.id}_${parsed.dateKey}`)) return;
      seenCaseDateKeys.add(`${c.id}_${parsed.dateKey}`);

      const practice = classifyCasePractice(c);
      const primaryClient =
        c.clientName ||
        c.client ||
        (Array.isArray(c.parties) && c.parties.length > 0 ? c.parties[0].name : '') ||
        'Firm Client';
      const matchedBranch = resolveBranchForRecord(c.branchId, c.branch || c.branchName, branches);
      const branchCode = getBranchCode(
        c.branchId || matchedBranch?.id,
        c.branchName || c.branch || matchedBranch?.name,
        matchedBranch?.city
      );

      pushEntry({
        id: `diary-c-${c.id}-${parsed.dateKey}`,
        dateKey: parsed.dateKey,
        sortTs: parsed.sortTs,
        code: c.suitNumber || c.firmRefNumber || c.case_number || c.id || 'MK-MATTER',
        title: c.title || primaryClient,
        client: primaryClient,
        branchCode,
        branchName: c.branchName || c.branch || matchedBranch?.name || 'Firmwide',
        purpose: c.nextHearingPurpose || c.stage || c.status || 'Scheduled Hearing',
        timeLabel: '',
        rawCase: c,
        isMortgage: practice === 'Mortgages',
      });
    });

    byDate.forEach((list) => {
      list.sort((a, b) => a.sortTs - b.sortTs || a.code.localeCompare(b.code));
    });

    return byDate;
  }, [cases, hearings, branches, eatTodayKey]);

  const diaryCalendarMeta = useMemo(() => {
    const { year, month } = diaryMonth;
    const monthPrefix = `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}`;
    const firstUtcDay = new Date(Date.UTC(year, month, 1)).getUTCDay();
    const leadingBlanks = (firstUtcDay + 6) % 7; // Monday-first grid
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const monthLabel = new Date(Date.UTC(year, month, 1)).toLocaleDateString('en-GB', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });

    const days: Array<{ day: number; dateKey: string; count: number; isToday: boolean }> = [];
    let monthUpcomingCount = 0;
    let firstUpcomingDateKeyInMonth: string | null = null;

    for (let day = 1; day <= daysInMonth; day++) {
      const dateKey = `${monthPrefix}-${String(day).padStart(2, '0')}`;
      const count = firmwideUpcomingByDate.get(dateKey)?.length || 0;
      if (count > 0) {
        monthUpcomingCount += count;
        if (!firstUpcomingDateKeyInMonth) firstUpcomingDateKeyInMonth = dateKey;
      }
      days.push({
        day,
        dateKey,
        count,
        isToday: dateKey === eatTodayKey,
      });
    }

    return {
      monthPrefix,
      monthLabel,
      leadingBlanks,
      days,
      monthUpcomingCount,
      firstUpcomingDateKeyInMonth,
    };
  }, [diaryMonth, firmwideUpcomingByDate, eatTodayKey]);

  const handleShiftDiaryMonth = (delta: number) => {
    setDiaryMonth((prev) => {
      const nextUtc = new Date(Date.UTC(prev.year, prev.month + delta, 1));
      const nextYear = nextUtc.getUTCFullYear();
      const nextMonth = nextUtc.getUTCMonth();
      const nextPrefix = `${String(nextYear).padStart(4, '0')}-${String(nextMonth + 1).padStart(2, '0')}`;
      if (eatTodayKey.startsWith(nextPrefix)) {
        setSelectedDiaryDateKey(eatTodayKey);
      } else {
        const firstWithCases = Array.from(firmwideUpcomingByDate.keys())
          .filter((k) => k.startsWith(nextPrefix))
          .sort()[0];
        setSelectedDiaryDateKey(firstWithCases || `${nextPrefix}-01`);
      }
      return { year: nextYear, month: nextMonth };
    });
  };

  const handleResetDiaryToToday = () => {
    const [y, m] = eatTodayKey.split('-').map(Number);
    if (y && m) setDiaryMonth({ year: y, month: m - 1 });
    setSelectedDiaryDateKey(eatTodayKey);
  };

  const selectedDiaryDayCases = useMemo(
    () => firmwideUpcomingByDate.get(selectedDiaryDateKey) || [],
    [firmwideUpcomingByDate, selectedDiaryDateKey]
  );

  const selectedDiaryDateLabel = useMemo(() => {
    const parts = selectedDiaryDateKey.split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return selectedDiaryDateKey;
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).toLocaleDateString('en-GB', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }, [selectedDiaryDateKey]);

  // Live matter search results banner (top matched cases with match-dimension badges)
  const matchingCases = useMemo(() => {
    if (!isGlobalSearchActive) return [];
    return searchMatchedCases.slice(0, 6);
  }, [isGlobalSearchActive, searchMatchedCases]);

  // Derived metrics for Modular 3-Column Workspace Cards (reusing existing AppContext & dashboard state)
  const myAssignedActiveCount = useMemo(() => {
    const userTokens = [
      effectiveUser?.name,
      effectiveUser?.email,
      effectiveUser?.id,
    ]
      .filter(Boolean)
      .map((v) => String(v).trim().toLowerCase());
    if (userTokens.length === 0) return 0;

    return cases.filter((c) => {
      if (isCaseClosed(c)) return false;
      const assignees = [
        (c as any).leadCounsel,
        (c as any).lead_advocate,
        (c as any).assignedTo,
        (c as any).assignedAdvocate,
        (c as any).advocate,
        (c as any).handlingAdvocate,
      ]
        .filter(Boolean)
        .map((v) => String(v).trim().toLowerCase());
      return assignees.some((a) => userTokens.some((t) => a === t || (t.length >= 4 && a.includes(t))));
    }).length;
  }, [cases, effectiveUser?.name, effectiveUser?.email, effectiveUser?.id]);

  const recentIndexedDocuments = useMemo(() => {
    const caseById = new Map<string, CaseItem>();
    cases.forEach((c) => {
      if (c?.id) caseById.set(c.id, c);
    });
    return [...searchMatchedDocuments]
      .sort((a, b) => String(b.filingDate || '').localeCompare(String(a.filingDate || '')))
      .slice(0, 3)
      .map((doc) => ({
        doc,
        linkedCase: doc.caseId ? caseById.get(doc.caseId) : undefined,
      }));
  }, [searchMatchedDocuments, cases]);

  const recentTeamActivity = useMemo(() => {
    interface TeamActivityItem {
      id: string;
      title: string;
      meta: string;
      timeLabel: string;
      badge: string;
      rawCase?: CaseItem;
      targetTab?: string;
    }

    const caseById = new Map<string, CaseItem>();
    cases.forEach((c) => {
      if (c?.id) caseById.set(c.id, c);
    });

    const items: TeamActivityItem[] = [];
    const normalizedBranchId = String(activeBranchId || '').trim().toLowerCase();
    const isBranchFiltered =
      Boolean(normalizedBranchId) &&
      normalizedBranchId !== 'all' &&
      normalizedBranchId !== 'all firm branches';

    // 1. Real audit log trail from AppContext when available
    if (Array.isArray(auditLogs) && auditLogs.length > 0 && !isOnlyFinanceAssistant) {
      const targetBranch = branches.find((b) => b.id.toLowerCase() === normalizedBranchId);
      const filteredLogs = isBranchFiltered
        ? auditLogs.filter((log) =>
            !log.branch
              ? true
              : matchesBranchRecord(
                  undefined,
                  log.branch,
                  normalizedBranchId,
                  targetBranch?.name || activeBranchLabel,
                  targetBranch?.city
                )
          )
        : auditLogs;

      filteredLogs.slice(0, 4).forEach((log) => {
        const linkedCase = log.case_id ? caseById.get(log.case_id) : undefined;
        const actionVerb =
          log.action === 'INSERT'
            ? 'Created'
            : log.action === 'DELETE'
            ? 'Removed'
            : log.action === 'UPDATE'
            ? 'Updated'
            : String(log.action || 'Activity');
        const createdDate = log.created_at ? new Date(log.created_at) : null;
        const timeLabel =
          createdDate && !Number.isNaN(createdDate.getTime())
            ? createdDate.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
            : 'Recent';
        items.push({
          id: `act-log-${log.id}`,
          title: `${actionVerb} ${log.case_number || linkedCase?.suitNumber || linkedCase?.title || 'Firm Record'}`,
          meta: `${log.performed_by || log.user_email || 'Firm Staff'}${log.branch ? ` · ${log.branch}` : ''}`,
          timeLabel,
          badge: actionVerb,
          rawCase: linkedCase,
        });
      });
    }

    // 2. Fallback / supplement from active branch-scoped matters so activity card stays live
    if (items.length < 4 && !isOnlyFinanceAssistant) {
      const sortedCases = [...searchMatchedCases].sort((a, b) => {
        const aTime = String((a as any).updatedAt || (a as any).updated_at || (a as any).createdAt || (a as any).filingDate || '');
        const bTime = String((b as any).updatedAt || (b as any).updated_at || (b as any).createdAt || (b as any).filingDate || '');
        return bTime.localeCompare(aTime);
      });
      for (const c of sortedCases) {
        if (items.length >= 4) break;
        if (items.some((it) => it.rawCase?.id === c.id)) continue;
        const matchedBranch = resolveBranchForRecord(c.branchId, c.branch || c.branchName, branches);
        const branchCode = getBranchCode(
          c.branchId || matchedBranch?.id,
          c.branchName || c.branch || matchedBranch?.name,
          matchedBranch?.city
        );
        const rawDate = (c as any).updatedAt || (c as any).updated_at || (c as any).filingDate || '';
        const parsedDate = rawDate ? new Date(rawDate) : null;
        const timeLabel =
          parsedDate && !Number.isNaN(parsedDate.getTime())
            ? parsedDate.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
            : c.status || 'Active';
        items.push({
          id: `act-case-${c.id}`,
          title: `${c.suitNumber || c.firmRefNumber || c.case_number || 'Matter'} · ${c.title || c.clientName || 'Active File'}`,
          meta: `${branchCode} · ${c.stage || c.status || 'Active Docket'}`,
          timeLabel,
          badge: isCaseClosed(c) ? 'Closed' : 'Matter',
          rawCase: c,
        });
      }
    }

    // 3. Supplement with recent firm announcements (also serves Finance Assistant mode cleanly)
    if (items.length < 4) {
      for (const notice of firmAnnouncements) {
        if (items.length >= 4) break;
        items.push({
          id: `act-ann-${notice.id}`,
          title: notice.title,
          meta: `${notice.issuer} · ${notice.branchScope}`,
          timeLabel: formatAnnouncementTimestamp(notice.createdAtIso, notice.date),
          badge: notice.category || 'Notice',
          targetTab: 'announcements',
        });
      }
    }

    return items;
  }, [
    auditLogs,
    cases,
    searchMatchedCases,
    firmAnnouncements,
    activeBranchId,
    activeBranchLabel,
    branches,
    isOnlyFinanceAssistant,
  ]);

  const activeFirmBranchCount = useMemo(
    () => resolvedBranchOptions.filter((b) => b.id !== 'all').length,
    [resolvedBranchOptions]
  );

  const activeFirmStaffCount = useMemo(
    () => (unifiedStaffDirectory.length > 0 ? unifiedStaffDirectory.length : availableUsers.length),
    [unifiedStaffDirectory.length, availableUsers.length]
  );

  const todayDisplayLabel = useMemo(() => {
    const parts = eatTodayKey.split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return eatTodayKey;
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).toLocaleDateString('en-GB', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }, [eatTodayKey]);

  const todayFirmwideCases = useMemo(
    () => firmwideUpcomingByDate.get(eatTodayKey) || [],
    [firmwideUpcomingByDate, eatTodayKey]
  );

  // Quick Action Modal States
  const defaultCaseId = branchScopedCases[0]?.id || cases[0]?.id || '';
  // Requisition form state is managed inside shared MkERequisitionForm

  const [docCaseId, setDocCaseId] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [docType, setDocType] = useState<PleadingDocument['documentType']>('Legal Submissions');
  const [docFileName, setDocFileName] = useState('');
  const [docFileSize, setDocFileSize] = useState('');

  const [noteCaseId, setNoteCaseId] = useState('');
  const [noteCategory, setNoteCategory] = useState<ProgressiveNote['category']>('Court Milestone');
  const [noteContent, setNoteContent] = useState('');
  const [submittingNote, setSubmittingNote] = useState(false);

  const [leaveTypePolicies, setLeaveTypePolicies] = useState<LeaveTypePolicy[]>(() => readCachedLeaveTypes());
  const [myLeaveHistory, setMyLeaveHistory] = useState<
    Array<{ id: string; employee_id: string; leave_type: string; start_date: string; end_date: string; status: string; employeeEmail?: string }>
  >([]);
  const [submittingLeave, setSubmittingLeave] = useState(false);
  const [myLeaveSnapshots, setMyLeaveSnapshots] = useState<LeaveYearSnapshotRecord[]>(() =>
    readCachedLeaveYearSnapshots()
  );

  const myPendingLeaveCount = useMemo(() => {
    const userTokens = [
      effectiveUser?.id,
      effectiveUser?.employeeId,
      (effectiveUser as any)?.employee_id,
      effectiveUser?.email,
    ]
      .filter(Boolean)
      .map((v) => String(v).trim().toLowerCase());
    if (userTokens.length === 0) return 0;

    return myLeaveHistory.filter((rec) => {
      const status = String(rec.status || '').toLowerCase();
      if (!status.includes('pending')) return false;
      const recTokens = [rec.employee_id, rec.employeeEmail]
        .filter(Boolean)
        .map((v) => String(v).trim().toLowerCase());
      return recTokens.some((t) => userTokens.includes(t));
    }).length;
  }, [myLeaveHistory, effectiveUser]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleTypesChanged = () => setLeaveTypePolicies(readCachedLeaveTypes());
    window.addEventListener(LEAVE_TYPES_UPDATED_EVENT, handleTypesChanged);
    return () => window.removeEventListener(LEAVE_TYPES_UPDATED_EVENT, handleTypesChanged);
  }, []);

  const loadMyLeaveHistory = useCallback((forceRefresh: boolean = false) => {
    void safePbGetFullList<any>('leave_requests', {
      sort: '-created',
      pageSize: 150,
      cacheTtlMs: 8000,
      skipCache: forceRefresh,
    }).then((res) => {
      const remote = !res.error && Array.isArray(res.data)
        ? res.data.map(normalizeLeaveRecord)
        : [];
      let localList: any[] = [];
      if (typeof window !== 'undefined') {
        for (const storageKey of [LOCAL_LEAVE_REQUESTS_KEY, 'mk_staff_leave_requests_v1']) {
          try {
            const parsed = JSON.parse(window.localStorage.getItem(storageKey) || '[]');
            if (Array.isArray(parsed)) {
              localList.push(...parsed.map(normalizeLeaveRecord));
            }
          } catch {
            // ignore malformed cache
          }
        }
      }
      const merged = new Map<string, any>();
      remote.forEach((item: any) => {
        if (item?.id) merged.set(String(item.id), item);
      });
      localList.forEach((item: any) => {
        if (item?.id && !merged.has(String(item.id))) merged.set(String(item.id), item);
      });
      setMyLeaveHistory(Array.from(merged.values()));
    });
  }, []);

  useEffect(() => {
    loadMyLeaveHistory(leaveRefreshKey > 0);
    if (typeof window === 'undefined') return;
    const handleRefresh = () => loadMyLeaveHistory(true);
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        loadMyLeaveHistory(true);
      }
    };
    window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, handleRefresh);
    window.addEventListener('mk_leave_status_changed', handleRefresh);
    window.addEventListener('focus', handleRefresh);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    return () => {
      window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, handleRefresh);
      window.removeEventListener('mk_leave_status_changed', handleRefresh);
      window.removeEventListener('focus', handleRefresh);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [loadMyLeaveHistory, leaveRefreshKey]);

  useEffect(() => {
    if (activeModal !== 'leave') return;
    void loadUnifiedDirectory({ fallbackUsers: availableUsers }).then((list) => {
      if (Array.isArray(list) && list.length > 0) setUnifiedStaffDirectory(list);
    });
    void loadLeaveTypes({ forceRefresh: true }).then((res) => {
      if (res?.policies?.length) setLeaveTypePolicies(res.policies);
    });
    void loadLeaveYearSnapshots({ forceRefresh: true }).then((res) => {
      if (res?.snapshots) setMyLeaveSnapshots(res.snapshots);
    });
    void loadInitialLeaveAllocations({ forceRefresh: true });
    void loadLeaveBalanceAdjustments({ forceRefresh: true });
    loadMyLeaveHistory(true);
  }, [activeModal, availableUsers, loadMyLeaveHistory]);

  useEffect(() => {
    if (!activeModal || activeModal === 'leave') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActiveModal(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [activeModal]);

  const openQuickModal = (modal: QuickModalType) => {
    if (modal === 'document' && !docCaseId) setDocCaseId(defaultCaseId);
    if (modal === 'note' && !noteCaseId) setNoteCaseId(defaultCaseId);
    setActiveModal(modal);
  };

  const handleSubmitRequisition = async (input: CreateCashRequisitionInput): Promise<boolean> => {
    const enrichedInput: CreateCashRequisitionInput = {
      ...input,
      branchId: input.branchId || effectiveUser?.branchId || (effectiveUser as any)?.branch_id || undefined,
      branchName: input.branchName || input.branch || activeBranchLabel,
      branch: input.branch || activeBranchLabel,
      requesterId: input.requesterId || effectiveUser?.id || effectiveUser?.employeeId || undefined,
      requesterEmail: input.requesterEmail || effectiveUser?.email || undefined,
      requesterName: input.requesterName || effectiveUser?.name || 'Firm Staff',
      requesterRole:
        input.requesterRole ||
        resolveRoleDisplayTitle(
          effectiveUser?.role,
          effectiveUser?.roleTitle,
          effectiveUser?.roleId,
          'Firm Staff'
        ),
    };

    if (onCreateCashRequisition) {
      const created = await onCreateCashRequisition(enrichedInput);
      if (!created) return false;
      setActiveModal(null);
      return true;
    }

    const existing = loadLocalRequisitions();
    const pbRes = await createRequisitionInPocketBase(enrichedInput, existing);
    if (!pbRes.ok || !pbRes.requisition) {
      showCleanMessage(pbRes.error || 'Failed to submit requisition to PocketBase.', 'warning');
      return false;
    }

    saveLocalRequisitions([pbRes.requisition, ...existing]);
    showCleanMessage(
      `MK eRequisition ${pbRes.requisition.referenceCode} submitted.`,
      'success'
    );
    setActiveModal(null);
    return true;
  };

  const handleSubmitDocument = (e: React.FormEvent) => {
    e.preventDefault();
    if (!docTitle.trim()) {
      showCleanMessage('Enter a document title before indexing.', 'warning');
      return;
    }
    const matchedCase = cases.find((c) => c.id === docCaseId) || branchScopedCases[0] || cases[0];
    const suitNo = matchedCase?.suitNumber || matchedCase?.firmRefNumber || '';
    const ext = docFileName.split('.').pop()?.toLowerCase();
    const fileFormat: PleadingDocument['fileFormat'] =
      ext === 'docx' || ext === 'doc' ? 'docx' : ext === 'xlsx' || ext === 'xls' ? 'xlsx' : 'pdf';
    addDocument({
      caseId: matchedCase?.id || '',
      suitNumber: suitNo,
      title: docTitle.trim(),
      documentType: docType,
      fileFormat,
      fileSize: docFileSize.trim() || undefined,
      filingDate: new Date().toISOString().slice(0, 10),
      filedBy: effectiveUser?.name || 'Advocate',
      courtRegistryStamp: false,
      summary: docFileName ? `Uploaded file: ${docFileName}` : undefined,
      version: 1,
      branchId: matchedCase?.branchId || (activeBranchId !== 'all' ? activeBranchId : effectiveUser?.branchId),
      branchName: matchedCase?.branchName || matchedCase?.branch || (activeBranchId !== 'all' ? activeBranchLabel : effectiveUser?.branchName),
    });
    setDocTitle('');
    setDocFileName('');
    setDocFileSize('');
    setActiveModal(null);
  };

  const handleSubmitCaseNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteContent.trim()) {
      showCleanMessage('Enter case note details before saving.', 'warning');
      return;
    }
    const matchedCase = cases.find((c) => c.id === noteCaseId) || branchScopedCases[0] || cases[0];
    if (!matchedCase) {
      showCleanMessage('Select an active matter to attach this note.', 'warning');
      return;
    }
    setSubmittingNote(true);
    try {
      await addProgressiveNote(matchedCase.id, {
        author: effectiveUser?.name || 'Advocate',
        authorRole: resolveRoleDisplayTitle(
          effectiveUser?.role,
          effectiveUser?.roleTitle,
          effectiveUser?.roleId
        ),
        category: noteCategory,
        content: noteContent.trim(),
      });
      setNoteContent('');
      setActiveModal(null);
      showCleanMessage(`Case note saved to ${matchedCase.suitNumber || matchedCase.firmRefNumber}.`, 'success');
    } catch {
      showCleanMessage('Unable to save case note.', 'error');
    } finally {
      setSubmittingNote(false);
    }
  };

  const handleSubmitLeaveRequest = async (payload: ProgressiveLeaveSubmitPayload) => {
    const requesterEmpId =
      effectiveUser?.employeeId || effectiveUser?.employee_id || effectiveUser?.id || '';
    const activeRestriction = checkActiveLeaveRequestRestriction({
      requester: {
        id: requesterEmpId || 'me',
        userId: effectiveUser?.id || null,
        employeeId: effectiveUser?.employeeId || effectiveUser?.employee_id || null,
        email: effectiveUser?.email || '',
        name: effectiveUser?.name || 'Firm Staff',
      },
      leaveRequests: myLeaveHistory,
      staffDirectory: unifiedStaffDirectory,
      isSelf: true,
    });
    if (activeRestriction.blocked) {
      const msg =
        activeRestriction.message ||
        'You cannot submit a new leave request while you already have an active pending or approved leave period.';
      showCleanMessage(msg, 'warning');
      throw new Error(msg);
    }

    setSubmittingLeave(true);
    try {
      const res = await submitLeaveRequest({
        employee_id: payload.employeeId || requesterEmpId,
        employee_name: effectiveUser?.name || payload.name || 'Firm Staff',
        employee_email: effectiveUser?.email || payload.email || '',
        department: effectiveUser?.branchName || 'Kampala HQ',
        job_title: effectiveUser?.roleTitle || effectiveUser?.role || 'Staff',
        leave_type: payload.leaveType,
        start_date: payload.startDate,
        end_date: payload.endDate,
        reason: payload.reason.trim(),
        status: 'Pending',
        attachmentFile: payload.attachmentFile,
        attachmentFiles: payload.attachmentFiles,
        configuredHolidays: systemSettings?.publicHolidays,
      });

      if (!res.success && !res.data && !(res.error && res.error.includes('not yet created'))) {
        const msg = res.error || 'Unable to submit leave request.';
        showCleanMessage(msg, 'warning');
        throw new Error(msg);
      }

      const createdRecordId = res.data?.id || `lv-${Date.now()}`;
      const localRecord = {
        id: createdRecordId,
        collectionId: res.data?.collectionId,
        collectionName: res.data?.collectionName || 'leave_requests',
        employee_id: res.data?.employee_id || requesterEmpId,
        employee_name: effectiveUser?.name || 'Firm Staff',
        employeeEmail: effectiveUser?.email || '',
        leave_type: payload.leaveType,
        start_date: payload.startDate,
        end_date: payload.endDate,
        days_requested: payload.workingDays,
        reason: payload.reason.trim(),
        status: 'Pending',
        supporting_document: res.data?.supporting_document || null,
        attachment: res.data?.attachment || null,
        attachmentName: res.attachmentMeta?.name || undefined,
        attachmentSize: res.attachmentMeta?.size ?? undefined,
        attachmentUrl: res.attachmentMeta?.url || undefined,
      };

      if (!res.persistedInSupabase && typeof window !== 'undefined') {
        try {
          const prev = JSON.parse(window.localStorage.getItem(LOCAL_LEAVE_REQUESTS_KEY) || '[]');
          window.localStorage.setItem(
            LOCAL_LEAVE_REQUESTS_KEY,
            JSON.stringify([localRecord, ...prev])
          );
        } catch {
          // ignore
        }
      }

      await submitLeaveWorkflowSubmission({
        requestRecord: { ...res.data, ...localRecord },
        requester: {
          id: requesterEmpId,
          userId: effectiveUser?.id,
          employeeId: effectiveUser?.employeeId || effectiveUser?.employee_id,
          email: effectiveUser?.email,
          name: effectiveUser?.name,
        },
        level1Approver: payload.approver,
        workingDays: payload.workingDays,
        attachment: res.attachmentMeta || undefined,
      });

      setLeaveRefreshKey((k) => k + 1);
      setActiveModal(null);
      showCleanMessage(
        `${payload.leaveType} (${payload.workingDays} working day${
          payload.workingDays === 1 ? '' : 's'
        }) submitted for approval.`,
        'success'
      );
    } catch (err: any) {
      const msg = err?.message || 'Unable to submit leave request.';
      showCleanMessage(msg, 'error');
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      setSubmittingLeave(false);
    }
  };

  const triggerNewCase = () => {
    if (!canCreateNewCase) {
      showCleanMessage(
        'Read-Only Case Access: Managing Partner can view all cases, add case notes, and export case lists, but cannot create new cases.',
        'warning'
      );
      return;
    }
    if (onOpenNewCase) onOpenNewCase();
    else setIsNewCaseModalOpen(true);
  };

  return (
    <div className="space-y-5">
      {/* Standalone fallback header only if mounted outside DashboardLayout */}
      {!hideTopHeader && (
        <header className="sticky top-0 z-20 px-4 py-3 bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[240px] max-w-xl">
            <Search className="w-4 h-4 text-[#556B82] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => handleSearchChange(e.target.value)}
              placeholder="Search Case File # (e.g. LF-2026), Doc Code (e.g. DOC-PLD), or Client..."
              className="w-full h-9 pl-10 pr-8 text-xs sm:text-sm bg-[#F5F6F7] dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg text-[#1D2D3E] dark:text-slate-100 placeholder:text-[#556B82]/75 focus:outline-none focus:border-[#0070F2]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => handleSearchChange('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#556B82] hover:text-[#0070F2] p-1 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="relative flex items-center">
            <Building2 className="w-3.5 h-3.5 text-[#556B82] absolute left-3 pointer-events-none" />
            <select
              aria-label="Active branch context"
              value={activeBranchId}
              onChange={(e) => handleBranchSelect(e.target.value)}
              className="h-9 pl-8 pr-7 text-xs font-semibold bg-white dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg text-[#1D2D3E] dark:text-slate-200 focus:outline-none focus:border-[#0070F2] cursor-pointer"
            >
              {resolvedBranchOptions.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        </header>
      )}

      {/* Live Global Search Results Bar (SAP Enterprise Search Overlay) */}
      {isGlobalSearchActive && (
        <section className="bg-white dark:bg-[#1D232A] border border-[#0070F2]/60 rounded-lg p-4 space-y-3 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#1D2D3E] dark:text-[#4DB1FF] flex-wrap">
              <Search className="w-3.5 h-3.5 text-[#0070F2] shrink-0" />
              <span>
                Global search for &ldquo;{trimmedSearchQuery}&rdquo; —{' '}
                <span className="tabular-nums font-bold">{searchMatchedCases.length}</span> case(s),{' '}
                <span className="tabular-nums font-bold">{searchMatchedMortgages.length}</span> mortgage(s),{' '}
                <span className="tabular-nums font-bold">{branchCaseBlocks.length}</span> branch(es)
              </span>
            </div>
            <button
              type="button"
              onClick={() => handleSearchChange('')}
              className="text-xs font-semibold text-[#556B82] hover:text-[#0070F2] dark:hover:text-white inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
              <span>Clear search</span>
            </button>
          </div>

          {matchingCases.length === 0 && searchMatchedMortgages.length === 0 && branchCaseBlocks.length === 0 ? (
            <div className="px-3 py-2.5 rounded-lg bg-[#F5F6F7] dark:bg-[#242C35] text-xs text-[#556B82] dark:text-slate-400">
              No records matched &ldquo;{trimmedSearchQuery}&rdquo; across Case IDs, client names, or branch codes.
            </div>
          ) : (
            matchingCases.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                {matchingCases.map((c) => {
                  const matchedBranch = resolveBranchForRecord(c.branchId, c.branch || c.branchName, branches);
                  const branchCode = getBranchCode(
                    c.branchId || matchedBranch?.id,
                    c.branchName || c.branch || matchedBranch?.name,
                    matchedBranch?.city
                  );
                  const matchDims = getCaseMatchDimensions(c, trimmedSearchQuery, branches);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setSelectedCase(c)}
                      className="text-left p-3 rounded-lg bg-[#F5F6F7] dark:bg-[#242C35] hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/15 border border-[#D9DFE6] dark:border-[#2E3742] hover:border-[#0070F2]/50 transition cursor-pointer flex items-start justify-between gap-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-mono font-bold text-[#0057D2] dark:text-[#4DB1FF] truncate tabular-nums">
                            {c.suitNumber || c.firmRefNumber || c.case_number || c.id}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[#0070F2] text-white font-mono text-[10px] font-semibold shrink-0">
                            {branchCode}
                          </span>
                        </div>
                        <p className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 truncate mt-1">
                          {c.title || c.clientName || c.client || 'Active Firm Matter'}
                        </p>
                        <p className="text-[11px] text-[#556B82] dark:text-slate-400 truncate mt-0.5">
                          {c.clientName || c.client || 'Firm Client'} · {c.status || 'Active'}
                        </p>
                        {matchDims.length > 0 && (
                          <div className="flex items-center gap-1 mt-1.5 flex-wrap">
                            {matchDims.map((dim) => (
                              <span
                                key={dim}
                                className="px-1.5 py-0.5 rounded bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0057D2] dark:text-[#4DB1FF] text-[9px] font-semibold uppercase tracking-wider"
                              >
                                {dim}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <ArrowUpRight className="w-4 h-4 text-[#556B82] shrink-0 mt-0.5" />
                    </button>
                  );
                })}
              </div>
            )
          )}
        </section>
      )}

      {/* 3x3 MODULAR WORKSPACE CARD GRID */}
      <section
        aria-label="Firm Workspace 3x3 Grid"
        className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 items-stretch"
      >
        {/* ================= ROW 1 ================= */}

        {/* SLOT 1 (Row 1, Left): Profile & Summary Block (Signed-In User + Existing 3 KPI Summary Blocks) */}
        <div className="rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_3px_rgba(29,45,62,0.04)] overflow-hidden flex flex-col h-full">
          <div className="px-5 py-3.5 border-b border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/80 dark:bg-[#242C35] flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-[#0070F2] text-white font-display text-xs font-bold flex items-center justify-center shrink-0 shadow-[0_2px_6px_rgba(0,112,242,0.25)]">
                {getInitials(effectiveUser?.name)}
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white tracking-tight truncate leading-tight">
                  {effectiveUser?.name || 'Firm Staff'}
                </h2>
                <p className="text-[11px] text-[#556B82] dark:text-slate-400 truncate flex items-center gap-1 mt-0.5">
                  <MapPin className="w-3 h-3 text-[#0070F2] shrink-0" />
                  <span className="truncate">{activeBranchLabel}</span>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('my_workspace')}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0070F2] hover:text-[#0040B0] dark:text-[#4DB1FF] dark:hover:text-white transition-colors shrink-0 cursor-pointer"
            >
              <span>Profile</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-4 flex-1 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between gap-2 text-[11px] text-[#556B82] dark:text-slate-400">
              <span className="truncate font-medium">
                {resolveRoleDisplayTitle(
                  effectiveUser?.role,
                  effectiveUser?.roleTitle,
                  effectiveUser?.roleId,
                  'Firm Staff'
                )}
              </span>
              <span className="tabular-nums font-semibold text-[#1D2D3E] dark:text-slate-200 shrink-0">
                {kpiMetrics.pendingCases + kpiMetrics.accomplishedCases} Total Matters
              </span>
            </div>

            <div className="space-y-2.5 flex-1 flex flex-col justify-between">
              {/* SAP Tile 1: Pending Cases */}
              <button
                type="button"
                onClick={() => (onOpenCases ? onOpenCases() : setActiveTab('catalogue'))}
                className="group w-full text-left rounded-lg bg-[#FAFBFC] dark:bg-[#242C35] hover:bg-white dark:hover:bg-[#2A333E] border border-[#D9DFE6] dark:border-[#2E3742] hover:border-[#0070F2] dark:hover:border-[#4DB1FF] hover:shadow-[0_6px_18px_-6px_rgba(0,112,242,0.18)] p-3.5 flex flex-col justify-between transition-all duration-150 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-md bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0070F2] dark:text-[#4DB1FF] group-hover:bg-[#0070F2] group-hover:text-white flex items-center justify-center shrink-0 transition-colors duration-150">
                      <FolderClock className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <span className="font-display text-[13px] font-bold text-[#1D2D3E] dark:text-white group-hover:text-[#0070F2] dark:group-hover:text-[#4DB1FF] transition-colors block truncate">
                        Pending Cases
                      </span>
                      <p className="text-[11px] text-[#556B82] dark:text-slate-400">
                        Active Docket
                      </p>
                    </div>
                  </div>
                  <span className="font-display text-2xl font-bold text-[#1D2D3E] dark:text-white tabular-nums tracking-tight leading-none shrink-0">
                    {kpiMetrics.pendingCases}
                  </span>
                </div>

                <div className="mt-2.5 pt-2 border-t border-[#E5E8EC] dark:border-[#2E3742] flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1 text-[11px] tabular-nums">
                  <span className="font-semibold text-[#188918] dark:text-emerald-400">
                    Active: {kpiMetrics.activePendingCases}
                  </span>
                  <span aria-hidden="true" className="text-[#C5CED7]">·</span>
                  <span className="font-semibold text-[#C35500] dark:text-amber-300">
                    Inactive: {kpiMetrics.inactivePendingCases}
                  </span>
                  <span aria-hidden="true" className="text-[#C5CED7]">·</span>
                  <span className="font-semibold text-[#0070F2] dark:text-[#4DB1FF]">
                    At Execution: {kpiMetrics.atExecutionPendingCases}
                  </span>
                </div>
              </button>

              {/* SAP Tile 2: Accomplished Cases (Concluded & Closed separated) */}
              <button
                type="button"
                onClick={() => (onOpenCases ? onOpenCases() : setActiveTab('catalogue'))}
                className="group w-full text-left rounded-lg bg-[#FAFBFC] dark:bg-[#242C35] hover:bg-white dark:hover:bg-[#2A333E] border border-[#D9DFE6] dark:border-[#2E3742] hover:border-[#0070F2] dark:hover:border-[#4DB1FF] hover:shadow-[0_6px_18px_-6px_rgba(0,112,242,0.18)] p-3.5 flex flex-col justify-between transition-all duration-150 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-md bg-[#EBF8EE] dark:bg-emerald-950/50 text-[#188918] dark:text-emerald-400 group-hover:bg-[#0070F2] group-hover:text-white flex items-center justify-center shrink-0 transition-colors duration-150">
                      <Award className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <span className="font-display text-[13px] font-bold text-[#1D2D3E] dark:text-white group-hover:text-[#0070F2] dark:group-hover:text-[#4DB1FF] transition-colors block truncate">
                        Accomplished Cases
                      </span>
                      <p className="text-[11px] text-[#556B82] dark:text-slate-400">
                        Disposition Breakdown
                      </p>
                    </div>
                  </div>
                  <span className="font-display text-2xl font-bold text-[#1D2D3E] dark:text-white tabular-nums tracking-tight leading-none shrink-0">
                    {kpiMetrics.accomplishedCases}
                  </span>
                </div>

                <div className="mt-2.5 pt-2 border-t border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between gap-2 text-[11px] tabular-nums">
                  <span className="font-semibold text-[#188918] dark:text-emerald-400">
                    Concluded: {kpiMetrics.concludedCases}
                  </span>
                  <span aria-hidden="true" className="text-[#C5CED7]">·</span>
                  <span className="font-semibold text-[#556B82] dark:text-slate-300">
                    Closed: {kpiMetrics.closedCases}
                  </span>
                </div>
              </button>

              {/* SAP Tile 3: Pending Approvals / Branch Mortgages */}
              <button
                type="button"
                onClick={() => {
                  if (showApprovalsNav) {
                    if (onOpenApprovals) onOpenApprovals();
                    else setActiveTab('approvals');
                  } else {
                    setActiveTab('mortgages');
                  }
                }}
                className="group w-full text-left rounded-lg bg-[#FAFBFC] dark:bg-[#242C35] hover:bg-white dark:hover:bg-[#2A333E] border border-[#D9DFE6] dark:border-[#2E3742] hover:border-[#0070F2] dark:hover:border-[#4DB1FF] hover:shadow-[0_6px_18px_-6px_rgba(0,112,242,0.18)] p-3.5 flex flex-col justify-between transition-all duration-150 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-md bg-[#FFF4E5] dark:bg-amber-950/50 text-[#C35500] dark:text-amber-400 group-hover:bg-[#0070F2] group-hover:text-white flex items-center justify-center shrink-0 transition-colors duration-150">
                      {showApprovalsNav ? (
                        <ClipboardList className="w-4 h-4" />
                      ) : (
                        <Landmark className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <span className="font-display text-[13px] font-bold text-[#1D2D3E] dark:text-white group-hover:text-[#0070F2] dark:group-hover:text-[#4DB1FF] transition-colors block truncate">
                        {showApprovalsNav ? 'Pending Approvals' : 'Branch Mortgages'}
                      </span>
                      <p className="text-[11px] text-[#556B82] dark:text-slate-400">
                        {showApprovalsNav ? 'Workflow Inbox' : 'Securities Portfolio'}
                      </p>
                    </div>
                  </div>
                  <span className="font-display text-2xl font-bold text-[#1D2D3E] dark:text-white tabular-nums tracking-tight leading-none shrink-0">
                    {showApprovalsNav ? kpiMetrics.approvals : kpiMetrics.mortgagesCount}
                  </span>
                </div>

                <div className="mt-2.5 pt-2 border-t border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between gap-2 text-[11px]">
                  <span
                    className={`font-semibold ${
                      (showApprovalsNav ? kpiMetrics.approvals : kpiMetrics.mortgagesCount) > 0
                        ? 'text-[#C35500] dark:text-amber-300'
                        : 'text-[#188918] dark:text-emerald-400'
                    }`}
                  >
                    {showApprovalsNav
                      ? kpiMetrics.approvals > 0
                        ? 'Awaiting authorization'
                        : 'Queue cleared'
                      : isGlobalSearchActive
                      ? 'Search matched'
                      : 'Securities active'}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 text-[#556B82] group-hover:text-[#0070F2] group-hover:translate-x-0.5 transition-all" />
                </div>
              </button>
            </div>
          </div>
        </div>

        {/* SLOT 2 (Row 1, Middle): "Today" Block — Today's Date, Firmwide Items Happening Today & Quick Actions */}
        <div className="rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_3px_rgba(29,45,62,0.04)] overflow-hidden flex flex-col h-full">
          <div className="px-5 py-3.5 border-b border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/80 dark:bg-[#242C35] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-md bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0070F2] dark:text-[#4DB1FF] border border-[#B3D7FF] dark:border-[#0070F2]/40 flex items-center justify-center shrink-0">
                <Zap className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white tracking-tight leading-tight truncate">
                  Today
                </h2>
                <p className="text-[11px] font-medium text-[#556B82] dark:text-slate-400 tabular-nums truncate">
                  {todayDisplayLabel}
                </p>
              </div>
            </div>
            <span className="px-2 py-0.5 rounded bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0057D2] dark:text-[#4DB1FF] text-[11px] font-semibold tabular-nums shrink-0">
              {todayFirmwideCases.length} {todayFirmwideCases.length === 1 ? 'case' : 'cases'}
            </span>
          </div>

          <div className="p-4 flex-1 flex flex-col justify-between gap-4">
            {/* Firmwide items happening today */}
            <div className="space-y-2.5 flex-1">
              {hasBirthdayToday && displayedCelebrants.length > 0 && (
                <div className="px-3 py-2 rounded-md bg-[#EBF5FF] dark:bg-[#0070F2]/20 border border-[#BFDBFE] dark:border-[#0070F2]/40 flex items-center gap-2 text-xs">
                  <Cake className="w-3.5 h-3.5 text-[#0057D2] dark:text-[#4DB1FF] shrink-0" />
                  <span className="font-semibold text-[#0F2942] dark:text-white truncate">
                    Birthday today: {displayedCelebrants.map((c) => c.name).join(', ')}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-slate-400">
                  Firmwide Schedule Today
                </span>
                {!isOnlyFinanceAssistant && (
                  <button
                    type="button"
                    onClick={() => (onOpenHearings ? onOpenHearings() : setActiveTab('causelist'))}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0070F2] hover:text-[#0040B0] dark:text-[#4DB1FF] dark:hover:text-white transition-colors cursor-pointer"
                  >
                    <span>Cause List</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>

              {isOnlyFinanceAssistant ? (
                <div className="p-3 rounded-md bg-[#FAFBFC] dark:bg-[#242C35] border border-[#E5E8EC] dark:border-[#2E3742] text-xs text-[#556B82] dark:text-slate-400">
                  {todayFirmwideCases.length > 0
                    ? `${todayFirmwideCases.length} firmwide scheduled appearance(s) across branches today.`
                    : `No firmwide hearings scheduled today (${diaryCalendarMeta.monthUpcomingCount} upcoming this month).`}
                </div>
              ) : todayFirmwideCases.length > 0 ? (
                <div className="max-h-48 overflow-y-auto divide-y divide-[#E5E8EC] dark:divide-[#2E3742] rounded-md border border-[#E5E8EC] dark:border-[#2E3742] bg-[#FAFBFC] dark:bg-[#1A2026]">
                  {todayFirmwideCases.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        if (item.rawCase) setSelectedCase(item.rawCase);
                        else if (item.isMortgage) setActiveTab('mortgages');
                        else setActiveTab('causelist');
                      }}
                      className="w-full text-left px-3 py-2.5 hover:bg-[#EBF5FF]/65 dark:hover:bg-[#0070F2]/15 transition-colors duration-150 cursor-pointer space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono text-[11px] font-semibold text-[#0057D2] dark:text-[#4DB1FF] truncate">
                            {item.code}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[#EBF5FF] dark:bg-[#242C35] text-[#0057D2] dark:text-[#4DB1FF] font-mono text-[10px] font-semibold shrink-0">
                            {item.branchCode}
                          </span>
                        </div>
                        {item.timeLabel && (
                          <span className="text-[11px] text-[#556B82] dark:text-slate-400 tabular-nums shrink-0">
                            {item.timeLabel}
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 truncate">
                        {item.title}
                      </p>
                      <p className="text-[11px] text-[#556B82] dark:text-slate-400 truncate">
                        {item.purpose} · {item.branchName}
                      </p>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="px-3 py-2.5 rounded-md bg-[#FAFBFC] dark:bg-[#242C35] border border-[#E5E8EC] dark:border-[#2E3742] text-xs text-[#556B82] dark:text-slate-400">
                    No firmwide court appearances scheduled for today.
                  </div>
                  {upcomingCasesRows.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const nextRow = upcomingCasesRows[0];
                        if (nextRow.rawCase) setSelectedCase(nextRow.rawCase);
                        else if (nextRow.isMortgage) setActiveTab('mortgages');
                      }}
                      className="w-full text-left px-3 py-2.5 rounded-md bg-[#F5F6F7] dark:bg-[#242C35] hover:bg-[#EBF5FF]/70 dark:hover:bg-[#0070F2]/15 border border-[#D9DFE6] dark:border-[#2E3742] hover:border-[#0070F2]/50 transition-colors cursor-pointer space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="font-semibold uppercase tracking-wider text-[#0057D2] dark:text-[#4DB1FF]">
                          Next Upcoming
                        </span>
                        <span className="font-semibold text-[#1D2D3E] dark:text-slate-200 tabular-nums">
                          {upcomingCasesRows[0].nextDateLabel}
                        </span>
                      </div>
                      <p className="text-xs font-semibold text-[#1D2D3E] dark:text-white truncate">
                        {upcomingCasesRows[0].title}
                      </p>
                      <p className="text-[11px] text-[#556B82] dark:text-slate-400 truncate">
                        {upcomingCasesRows[0].code} · {upcomingCasesRows[0].branch}
                      </p>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Existing Launchpad Quick Actions */}
            <div className="pt-3 border-t border-[#E5E8EC] dark:border-[#2E3742] space-y-2">
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-slate-400">
                Launchpad Quick Actions
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {!isOnlyFinanceAssistant && canCreateNewCase && (
                  <button
                    type="button"
                    onClick={triggerNewCase}
                    className="h-8 px-3 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] active:bg-[#0040B0] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_2px_6px_rgba(0,112,242,0.28)] transition-all duration-150 cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5 shrink-0" />
                    <span>New Case File</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => openQuickModal('requisition')}
                  className="h-8 px-3 rounded-lg bg-white dark:bg-[#242C35] hover:bg-[#EBF5FF] hover:text-[#0057D2] text-[#1D2D3E] dark:text-slate-200 border border-[#BCC6D2] dark:border-[#2E3742] hover:border-[#0070F2] text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 cursor-pointer whitespace-nowrap group"
                >
                  <Banknote className="w-3.5 h-3.5 text-[#0070F2] transition-colors duration-150 shrink-0" />
                  <span>eRequisition</span>
                </button>

                {!isOnlyFinanceAssistant && (
                  <>
                    <button
                      type="button"
                      onClick={() => openQuickModal('document')}
                      className="h-8 px-3 rounded-lg bg-white dark:bg-[#242C35] hover:bg-[#EBF5FF] hover:text-[#0057D2] text-[#1D2D3E] dark:text-slate-200 border border-[#BCC6D2] dark:border-[#2E3742] hover:border-[#0070F2] text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 cursor-pointer whitespace-nowrap group"
                    >
                      <Upload className="w-3.5 h-3.5 text-[#556B82] group-hover:text-[#0070F2] transition-colors duration-150 shrink-0" />
                      <span>Upload Doc</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => openQuickModal('note')}
                      className="h-8 px-3 rounded-lg bg-white dark:bg-[#242C35] hover:bg-[#EBF5FF] hover:text-[#0057D2] text-[#1D2D3E] dark:text-slate-200 border border-[#BCC6D2] dark:border-[#2E3742] hover:border-[#0070F2] text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 cursor-pointer whitespace-nowrap group"
                    >
                      <FileText className="w-3.5 h-3.5 text-[#556B82] group-hover:text-[#0070F2] transition-colors duration-150 shrink-0" />
                      <span>Case Note</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => openQuickModal('leave')}
                  className="h-8 px-3 rounded-lg bg-white dark:bg-[#242C35] hover:bg-[#EBF5FF] hover:text-[#0057D2] text-[#1D2D3E] dark:text-slate-200 border border-[#BCC6D2] dark:border-[#2E3742] hover:border-[#0070F2] text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 cursor-pointer whitespace-nowrap group"
                >
                  <CalendarDays className="w-3.5 h-3.5 text-[#556B82] group-hover:text-[#0070F2] transition-colors duration-150 shrink-0" />
                  <span>Request Leave</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* SLOT 3 (Row 1, Right): Monthly Firm Diary Calendar (Current Month + Firmwide Upcoming Cases by Day) */}
        <div className="rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_3px_rgba(29,45,62,0.04)] overflow-hidden flex flex-col h-full">
          <div className="px-5 py-3.5 border-b border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/80 dark:bg-[#242C35] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <CalendarDays className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
              <h2 className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white tracking-tight truncate">
                Firm Diary Calendar
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('causelist')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#0070F2] hover:text-[#0040B0] dark:text-[#4DB1FF] dark:hover:text-white transition-colors shrink-0 cursor-pointer"
            >
              <span>Full Diary</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-4 space-y-3">
            {/* Month Controls */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white truncate">
                  {diaryCalendarMeta.monthLabel}
                </span>
                <span className="px-2 py-0.5 rounded bg-[#EBF5FF] dark:bg-[#242C35] text-[#0057D2] dark:text-[#4DB1FF] text-xs font-semibold tabular-nums shrink-0">
                  {diaryCalendarMeta.monthUpcomingCount} upcoming
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {(!eatTodayKey.startsWith(diaryCalendarMeta.monthPrefix) ||
                  selectedDiaryDateKey !== eatTodayKey) && (
                  <button
                    type="button"
                    onClick={handleResetDiaryToToday}
                    className="px-2 py-1 rounded text-xs font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:bg-[#EBF5FF] dark:hover:bg-[#242C35] transition-colors cursor-pointer"
                  >
                    Today
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleShiftDiaryMonth(-1)}
                  aria-label="Previous month"
                  className="p-1.5 rounded-md border border-[#D9DFE6] dark:border-[#2E3742] text-[#556B82] dark:text-slate-300 hover:border-[#0070F2] hover:text-[#0070F2] dark:hover:text-[#4DB1FF] transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleShiftDiaryMonth(1)}
                  aria-label="Next month"
                  className="p-1.5 rounded-md border border-[#D9DFE6] dark:border-[#2E3742] text-[#556B82] dark:text-slate-300 hover:border-[#0070F2] hover:text-[#0070F2] dark:hover:text-[#4DB1FF] transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Weekday Headers */}
            <div className="grid grid-cols-7 gap-1 text-center">
              {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((dow) => (
                <span
                  key={dow}
                  className="text-xs font-semibold uppercase tracking-wide text-[#556B82] dark:text-slate-400 py-0.5"
                >
                  {dow}
                </span>
              ))}
            </div>

            {/* Monthly Grid */}
            <div className="grid grid-cols-7 gap-1">
              {Array.from({ length: diaryCalendarMeta.leadingBlanks }).map((_, idx) => (
                <div key={`diary-blank-${idx}`} className="h-10" aria-hidden="true" />
              ))}
              {diaryCalendarMeta.days.map((cell) => {
                const isSelected = selectedDiaryDateKey === cell.dateKey;
                const hasCases = cell.count > 0;
                return (
                  <button
                    key={cell.dateKey}
                    type="button"
                    onClick={() => setSelectedDiaryDateKey(cell.dateKey)}
                    aria-label={`${cell.dateKey}${hasCases ? ` (${cell.count} upcoming)` : ''}`}
                    className={`h-10 rounded-md flex flex-col items-center justify-center relative text-sm font-medium tabular-nums transition-colors duration-150 cursor-pointer ${
                      isSelected
                        ? 'bg-[#0070F2] text-white font-bold shadow-2xs'
                        : cell.isToday
                        ? 'bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0057D2] dark:text-[#4DB1FF] border border-[#0070F2]/40 font-bold'
                        : hasCases
                        ? 'bg-[#F5F6F7] dark:bg-[#242C35] text-[#1D2D3E] dark:text-white font-semibold hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/15'
                        : 'text-[#1D2D3E] dark:text-slate-300 hover:bg-[#F5F6F7] dark:hover:bg-[#242C35]'
                    }`}
                  >
                    <span className="leading-none">{cell.day}</span>
                    {hasCases && (
                      <span
                        className={`mt-1 w-1.5 h-1.5 rounded-full ${
                          isSelected ? 'bg-white' : 'bg-[#0070F2] dark:bg-[#4DB1FF]'
                        }`}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selected Day Firmwide Upcoming Cases */}
          <div className="mt-auto border-t border-[#E5E8EC] dark:border-[#2E3742] bg-[#FAFBFC] dark:bg-[#1A2026]">
            <div className="px-4 py-2.5 border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-xs font-bold text-[#1D2D3E] dark:text-white truncate">
                  {selectedDiaryDateLabel}
                </span>
                {selectedDiaryDateKey === eatTodayKey && (
                  <span className="px-1.5 py-0.5 rounded bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0057D2] dark:text-[#4DB1FF] text-[11px] font-semibold shrink-0">
                    Today
                  </span>
                )}
              </div>
              <span className="text-xs font-semibold text-[#556B82] dark:text-slate-400 tabular-nums shrink-0">
                {selectedDiaryDayCases.length}{' '}
                {selectedDiaryDayCases.length === 1 ? 'case' : 'cases'}
              </span>
            </div>

            {isOnlyFinanceAssistant ? (
              <div className="px-4 py-3 text-xs text-[#556B82] dark:text-slate-400">
                {selectedDiaryDayCases.length > 0
                  ? `${selectedDiaryDayCases.length} firmwide scheduled appearance(s) across branches on this date.`
                  : 'No firmwide scheduled appearances recorded for this date.'}
              </div>
            ) : selectedDiaryDayCases.length === 0 ? (
              <div className="px-4 py-3 text-xs text-[#556B82] dark:text-slate-400">
                No firmwide upcoming cases scheduled for this date.
              </div>
            ) : (
              <div className="max-h-40 overflow-y-auto divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
                {selectedDiaryDayCases.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.rawCase) setSelectedCase(item.rawCase);
                      else if (item.isMortgage) setActiveTab('mortgages');
                      else setActiveTab('causelist');
                    }}
                    className="w-full text-left px-4 py-2.5 hover:bg-[#EBF5FF]/60 dark:hover:bg-[#0070F2]/12 transition-colors duration-150 cursor-pointer space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-xs font-semibold text-[#0057D2] dark:text-[#4DB1FF] truncate">
                          {item.code}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-[#EBF5FF] dark:bg-[#242C35] text-[#0057D2] dark:text-[#4DB1FF] font-mono text-[11px] font-semibold shrink-0">
                          {item.branchCode}
                        </span>
                      </div>
                      {item.timeLabel && (
                        <span className="text-xs text-[#556B82] dark:text-slate-400 tabular-nums shrink-0">
                          {item.timeLabel}
                        </span>
                      )}
                    </div>
                    <p className="text-sm font-semibold text-[#1D2D3E] dark:text-slate-100 truncate">
                      {item.title}
                    </p>
                    <p className="text-xs text-[#556B82] dark:text-slate-400 truncate">
                      {item.purpose} · {item.branchName}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ================= ROW 2 ================= */}

        {/* SLOT 4 (Row 2, Left): Actions, Leave Requests & Queues */}
        <div className="rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_3px_rgba(29,45,62,0.04)] overflow-hidden flex flex-col h-full">
          <div className="px-5 py-3.5 border-b border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/80 dark:bg-[#242C35] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Compass className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
              <h2 className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white tracking-tight truncate">
                Actions &amp; Queues
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('my_workspace')}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0070F2] hover:text-[#0040B0] dark:text-[#4DB1FF] dark:hover:text-white transition-colors shrink-0 cursor-pointer"
            >
              <span>My Workspace</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-4 flex-1 flex flex-col justify-between gap-3.5">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-md bg-[#F5F6F7] dark:bg-[#242C35] border border-[#E5E8EC] dark:border-[#2E3742] px-2 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-slate-400">
                  {isOnlyFinanceAssistant ? 'Matters' : 'Assigned'}
                </p>
                <p className="font-display text-base font-bold text-[#1D2D3E] dark:text-white tabular-nums mt-0.5">
                  {isOnlyFinanceAssistant
                    ? kpiMetrics.pendingCases + kpiMetrics.accomplishedCases
                    : myAssignedActiveCount}
                </p>
              </div>
              <div className="rounded-md bg-[#F5F6F7] dark:bg-[#242C35] border border-[#E5E8EC] dark:border-[#2E3742] px-2 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-slate-400">
                  Approvals
                </p>
                <p className="font-display text-base font-bold text-[#C35500] dark:text-amber-300 tabular-nums mt-0.5">
                  {pendingApprovalsCount}
                </p>
              </div>
              <div className="rounded-md bg-[#F5F6F7] dark:bg-[#242C35] border border-[#E5E8EC] dark:border-[#2E3742] px-2 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-slate-400">
                  My Leave
                </p>
                <p className="font-display text-base font-bold text-[#0070F2] dark:text-[#4DB1FF] tabular-nums mt-0.5">
                  {myPendingLeaveCount}
                </p>
              </div>
            </div>

            <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] rounded-md border border-[#E5E8EC] dark:border-[#2E3742] overflow-hidden">
              <button
                type="button"
                onClick={() => openQuickModal('leave')}
                className="w-full text-left px-3.5 py-2.5 bg-[#FAFBFC] dark:bg-[#242C35]/60 hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/15 transition-colors cursor-pointer flex items-center justify-between gap-2"
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <CalendarDays className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
                  <span className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 truncate">
                    Submit Leave Request
                  </span>
                </span>
                <ArrowRight className="w-3.5 h-3.5 text-[#556B82] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => {
                  if (canAccessCashRequisitions) {
                    if (onOpenCashRequisitions) onOpenCashRequisitions();
                    else setActiveTab('cash_requisitions');
                  } else {
                    openQuickModal('requisition');
                  }
                }}
                className="w-full text-left px-3.5 py-2.5 bg-[#FAFBFC] dark:bg-[#242C35]/60 hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/15 transition-colors cursor-pointer flex items-center justify-between gap-2"
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <Banknote className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
                  <span className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 truncate">
                    {canAccessCashRequisitions ? 'Cash Requisitions Queue' : 'New MK eRequisition'}
                  </span>
                </span>
                <ArrowRight className="w-3.5 h-3.5 text-[#556B82] shrink-0" />
              </button>

              {canAccessApprovals && (
                <button
                  type="button"
                  onClick={() => (onOpenApprovals ? onOpenApprovals() : setActiveTab('approvals'))}
                  className="w-full text-left px-3.5 py-2.5 bg-[#FAFBFC] dark:bg-[#242C35]/60 hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/15 transition-colors cursor-pointer flex items-center justify-between gap-2"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <ClipboardList className="w-3.5 h-3.5 text-[#C35500] dark:text-amber-400 shrink-0" />
                    <span className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 truncate">
                      Approvals Inbox
                    </span>
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-[#FFF4E5] dark:bg-amber-950/60 text-[#C35500] dark:text-amber-300 text-[10px] font-bold tabular-nums shrink-0">
                    {pendingApprovalsCount}
                  </span>
                </button>
              )}

              {canAccessHr && (
                <button
                  type="button"
                  onClick={() => (onOpenHrModule ? onOpenHrModule() : setActiveTab('hr'))}
                  className="w-full text-left px-3.5 py-2.5 bg-[#FAFBFC] dark:bg-[#242C35]/60 hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/15 transition-colors cursor-pointer flex items-center justify-between gap-2"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <Users className="w-3.5 h-3.5 text-[#556B82] dark:text-slate-300 shrink-0" />
                    <span className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 truncate">
                      HR &amp; Leave Management
                    </span>
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 text-[#556B82] shrink-0" />
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              {!isOnlyFinanceAssistant && (
                <button
                  type="button"
                  onClick={() => (onOpenCases ? onOpenCases() : setActiveTab('catalogue'))}
                  className="group text-left px-3 py-2 rounded-md bg-[#FAFBFC] dark:bg-[#242C35] hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/15 border border-[#D9DFE6] dark:border-[#2E3742] hover:border-[#0070F2]/60 transition-all duration-150 cursor-pointer flex items-center gap-2"
                >
                  <Scale className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
                  <span className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 group-hover:text-[#0057D2] dark:group-hover:text-white truncate">
                    Catalogue
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveTab('mortgages')}
                className="group text-left px-3 py-2 rounded-md bg-[#FAFBFC] dark:bg-[#242C35] hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/15 border border-[#D9DFE6] dark:border-[#2E3742] hover:border-[#0070F2]/60 transition-all duration-150 cursor-pointer flex items-center gap-2"
              >
                <Landmark className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
                <span className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 group-hover:text-[#0057D2] dark:group-hover:text-white truncate">
                  Mortgages
                </span>
              </button>
              {!isOnlyFinanceAssistant && (
                <button
                  type="button"
                  onClick={() => setActiveTab('clients')}
                  className="group text-left px-3 py-2 rounded-md bg-[#FAFBFC] dark:bg-[#242C35] hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/15 border border-[#D9DFE6] dark:border-[#2E3742] hover:border-[#0070F2]/60 transition-all duration-150 cursor-pointer flex items-center gap-2"
                >
                  <Briefcase className="w-3.5 h-3.5 text-[#556B82] group-hover:text-[#0070F2] dark:text-slate-300 shrink-0" />
                  <span className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 group-hover:text-[#0057D2] dark:group-hover:text-white truncate">
                    Clients
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveTab('messenger')}
                className="group text-left px-3 py-2 rounded-md bg-[#FAFBFC] dark:bg-[#242C35] hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/15 border border-[#D9DFE6] dark:border-[#2E3742] hover:border-[#0070F2]/60 transition-all duration-150 cursor-pointer flex items-center gap-2"
              >
                <MessageSquare className="w-3.5 h-3.5 text-[#556B82] group-hover:text-[#0070F2] dark:text-slate-300 shrink-0" />
                <span className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 group-hover:text-[#0057D2] dark:group-hover:text-white truncate">
                  Messenger
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* SLOT 5 (Row 2, Middle): Branch Case Blocks & Team/Branch Activity Summary */}
        <div className="rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_3px_rgba(29,45,62,0.04)] overflow-hidden flex flex-col h-full">
          <div className="px-5 py-3.5 border-b border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/80 dark:bg-[#242C35] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Building2 className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
              <h2 className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white tracking-tight truncate">
                Branch Case Blocks
              </h2>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {activeBranchId !== 'all' && (
                <button
                  type="button"
                  onClick={() => handleBranchSelect('all')}
                  className="text-[11px] font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:text-[#0040B0] dark:hover:text-white transition-colors cursor-pointer"
                >
                  All
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveTab('branches')}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0070F2] hover:text-[#0040B0] dark:text-[#4DB1FF] dark:hover:text-white transition-colors cursor-pointer"
              >
                <span>Directory</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="px-4 py-2.5 border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between gap-2 bg-[#FAFBFC] dark:bg-[#1A2026]">
            <div className="flex items-center gap-3 text-[11px] text-[#556B82] dark:text-slate-400 tabular-nums">
              <span>
                <strong className="text-[#1D2D3E] dark:text-white">{activeFirmStaffCount}</strong> Staff
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-[#0070F2] dark:text-[#4DB1FF]">{activeFirmBranchCount}</strong> Branches
              </span>
            </div>

            <div
              role="tablist"
              aria-label="Switch branch view"
              className="inline-flex items-center p-0.5 rounded-md bg-white dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={branchModuleTab === 'branches'}
                onClick={() => setBranchModuleTab('branches')}
                className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                  branchModuleTab === 'branches'
                    ? 'bg-[#0070F2] text-white'
                    : 'text-[#556B82] dark:text-slate-400 hover:text-[#1D2D3E] dark:hover:text-white'
                }`}
              >
                Units
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={branchModuleTab === 'activity'}
                onClick={() => setBranchModuleTab('activity')}
                className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                  branchModuleTab === 'activity'
                    ? 'bg-[#0070F2] text-white'
                    : 'text-[#556B82] dark:text-slate-400 hover:text-[#1D2D3E] dark:hover:text-white'
                }`}
              >
                Activity
              </button>
            </div>
          </div>

          {branchModuleTab === 'branches' ? (
            <div className="p-4 flex-1">
              {branchCaseBlocks.length === 0 ? (
                <div className="p-5 text-center rounded-lg bg-[#F5F6F7] dark:bg-[#242C35] border border-dashed border-[#D9DFE6] dark:border-[#2E3742] text-xs text-[#556B82] dark:text-slate-400">
                  {isGlobalSearchActive
                    ? `No other branches matched “${trimmedSearchQuery}”.`
                    : 'No other firm branches are currently listed.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[310px] overflow-y-auto pr-0.5">
                  {branchCaseBlocks.map((branch) => {
                    const isSelected = activeBranchId.toLowerCase() === branch.id.toLowerCase();
                    return (
                      <button
                        key={branch.id}
                        type="button"
                        onClick={() => handleBranchSelect(isSelected ? 'all' : branch.id)}
                        className={`group text-left rounded-lg p-3 border transition-all duration-150 cursor-pointer flex flex-col justify-between gap-2.5 ${
                          isSelected
                            ? 'bg-gradient-to-br from-[#0057D2] to-[#0070F2] text-white border-[#0040B0] shadow-[0_8px_20px_-8px_rgba(0,112,242,0.5)]'
                            : 'bg-[#FAFBFC] dark:bg-[#242C35] hover:bg-white dark:hover:bg-[#2A333E] border-[#D9DFE6] dark:border-[#2E3742] hover:border-[#0070F2]/60 hover:shadow-[0_6px_16px_-10px_rgba(0,112,242,0.22)]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-1.5">
                          <div className="min-w-0">
                            <p
                              className={`font-display text-xs font-bold truncate ${
                                isSelected ? 'text-white' : 'text-[#1D2D3E] dark:text-white'
                              }`}
                            >
                              {branch.name}
                            </p>
                            <div className="flex items-center gap-1 mt-0.5">
                              <span
                                className={`px-1.5 py-0.5 rounded font-mono text-[9px] font-semibold shrink-0 transition-colors duration-150 ${
                                  isSelected
                                    ? 'bg-white/20 text-white'
                                    : 'bg-[#EBF5FF] group-hover:bg-[#0070F2] text-[#0057D2] group-hover:text-white dark:bg-[#1D232A] dark:text-[#4DB1FF]'
                                }`}
                              >
                                {branch.code}
                              </span>
                            </div>
                          </div>
                          <span
                            className={`font-display text-base font-bold tabular-nums leading-none shrink-0 ${
                              isSelected ? 'text-white' : 'text-[#1D2D3E] dark:text-white'
                            }`}
                          >
                            {branch.total}
                          </span>
                        </div>

                        <div
                          className={`pt-2 border-t grid grid-cols-3 gap-1 text-[10px] tabular-nums ${
                            isSelected ? 'border-white/20' : 'border-[#E5E8EC] dark:border-[#2E3742]'
                          }`}
                        >
                          <div>
                            <p className={isSelected ? 'text-[#D6EAFF]' : 'text-[#556B82] dark:text-slate-400'}>
                              Pend
                            </p>
                            <p className={`font-bold ${isSelected ? 'text-white' : 'text-[#1D2D3E] dark:text-slate-100'}`}>
                              {branch.pending}
                            </p>
                          </div>
                          <div>
                            <p className={isSelected ? 'text-[#D6EAFF]' : 'text-[#556B82] dark:text-slate-400'}>
                              Closed
                            </p>
                            <p className={`font-bold ${isSelected ? 'text-emerald-200' : 'text-[#188918] dark:text-emerald-400'}`}>
                              {branch.accomplished}
                            </p>
                          </div>
                          <div>
                            <p className={isSelected ? 'text-[#D6EAFF]' : 'text-[#556B82] dark:text-slate-400'}>
                              Mortg
                            </p>
                            <p className={`font-bold ${isSelected ? 'text-white' : 'text-[#0064D9] dark:text-[#4DB1FF]'}`}>
                              {branch.mortgages}
                            </p>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] flex-1">
              {recentTeamActivity.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-[#556B82] dark:text-slate-400">
                  No recent branch activity recorded for {activeBranchLabel}.
                </div>
              ) : (
                recentTeamActivity.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.rawCase && !isOnlyFinanceAssistant) {
                        setSelectedCase(item.rawCase);
                      } else if (item.targetTab) {
                        setActiveTab(item.targetTab as any);
                      } else if (canAccessRestrictedWorkflow) {
                        if (onOpenWorkload) onOpenWorkload();
                        else setActiveTab('legal_team');
                      } else {
                        setActiveTab('branches');
                      }
                    }}
                    className="w-full text-left px-4 py-2.5 hover:bg-[#EBF5FF]/60 dark:hover:bg-[#0070F2]/12 transition-colors duration-150 cursor-pointer space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="px-1.5 py-0.5 rounded bg-[#EBF5FF] dark:bg-[#242C35] text-[#0057D2] dark:text-[#4DB1FF] text-[10px] font-semibold shrink-0">
                        {item.badge}
                      </span>
                      <span className="text-[10px] text-[#556B82] dark:text-slate-400 tabular-nums shrink-0">
                        {item.timeLabel}
                      </span>
                    </div>
                    <p className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 truncate">
                      {item.title}
                    </p>
                    <p className="text-[11px] text-[#556B82] dark:text-slate-400 truncate">
                      {item.meta}
                    </p>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* SLOT 6 (Row 2, Right): Staff on Leave (StaffOnLeaveCard) */}
        <div className="h-full [&>div]:h-full [&>div]:flex [&>div]:flex-col">
          <StaffOnLeaveCard
            searchQuery={trimmedSearchQuery}
            refreshKey={leaveRefreshKey}
            canOpenHrModule={canAccessRestrictedWorkflow || canAccessHr}
            onOpenHrModule={() => (onOpenHrModule ? onOpenHrModule() : setActiveTab('hr'))}
            onRequestLeave={() => openQuickModal('leave')}
          />
        </div>

        {/* ================= ROW 3 ================= */}

        {/* SLOT 7 (Row 3, Left): Upcoming Cases, Important Documents & Firm Guidelines */}
        <div className="rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_3px_rgba(29,45,62,0.04)] overflow-hidden flex flex-col h-full">
          <div className="px-5 py-3.5 border-b border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/80 dark:bg-[#242C35] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {slot7Tab === 'upcoming' ? (
                <Scale className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
              ) : (
                <FolderOpen className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
              )}
              <h2 className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white tracking-tight truncate">
                {slot7Tab === 'upcoming' ? 'Upcoming Cases' : 'Documents & Guides'}
              </h2>
              <span className="text-xs text-[#556B82] font-semibold tabular-nums shrink-0">
                ({slot7Tab === 'upcoming' ? upcomingCasesRows.length : searchMatchedDocuments.length})
              </span>
            </div>

            {slot7Tab === 'upcoming' ? (
              <button
                type="button"
                onClick={() => {
                  if (activeCaseFilter === 'Mortgages') setActiveTab('mortgages');
                  else if (onOpenCases) onOpenCases();
                  else setActiveTab('catalogue');
                }}
                className="group inline-flex items-center gap-1 text-[11px] font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:text-[#0040B0] dark:hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0"
              >
                <span>View All</span>
                <ArrowRight className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
              </button>
            ) : (isSuperAdmin || isManagingPartnerRole) ? (
              <button
                type="button"
                onClick={() => (onOpenDocuments ? onOpenDocuments() : setActiveTab('documents'))}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0070F2] hover:text-[#0040B0] dark:text-[#4DB1FF] dark:hover:text-white transition-colors shrink-0 cursor-pointer"
              >
                <span>Open Vault</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            ) : !isOnlyFinanceAssistant ? (
              <button
                type="button"
                onClick={() => openQuickModal('document')}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0070F2] hover:text-[#0040B0] dark:text-[#4DB1FF] dark:hover:text-white transition-colors shrink-0 cursor-pointer"
              >
                <span>Index Doc</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            ) : null}
          </div>

          <div className="px-4 py-2.5 border-b border-[#E5E8EC] dark:border-[#2E3742] bg-[#FAFBFC] dark:bg-[#1A2026] flex flex-wrap items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label="Switch upcoming cases and documents"
              className="inline-flex items-center p-0.5 rounded-md bg-white dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={slot7Tab === 'upcoming'}
                onClick={() => setSlot7Tab('upcoming')}
                className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                  slot7Tab === 'upcoming'
                    ? 'bg-[#0070F2] text-white'
                    : 'text-[#556B82] dark:text-slate-400 hover:text-[#1D2D3E] dark:hover:text-white'
                }`}
              >
                Upcoming
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={slot7Tab === 'documents'}
                onClick={() => setSlot7Tab('documents')}
                className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                  slot7Tab === 'documents'
                    ? 'bg-[#0070F2] text-white'
                    : 'text-[#556B82] dark:text-slate-400 hover:text-[#1D2D3E] dark:hover:text-white'
                }`}
              >
                Docs &amp; Guides
              </button>
            </div>

            {slot7Tab === 'upcoming' && (
              <div
                role="tablist"
                aria-label="Filter upcoming cases by practice"
                className="inline-flex items-center p-0.5 rounded-md bg-white dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742]"
              >
                {(['Litigation', 'Mortgages'] as CaseFilterTab[]).map((tab) => {
                  const selected = activeCaseFilter === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setActiveCaseFilter(tab)}
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-all duration-150 cursor-pointer whitespace-nowrap ${
                        selected
                          ? 'bg-[#0070F2] text-white shadow-2xs'
                          : 'text-[#556B82] dark:text-slate-400 hover:text-[#1D2D3E] dark:hover:text-slate-200'
                      }`}
                    >
                      {tab}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {slot7Tab === 'upcoming' ? (
            <div className="flex-1 flex flex-col justify-between">
              {isOnlyFinanceAssistant ? (
                <div className="px-5 py-6 text-center space-y-2">
                  <p className="text-xs font-semibold text-[#1D2D3E] dark:text-white">
                    Firm-Wide Statistics Mode ({upcomingCasesRows.length} scheduled appearances across {activeBranchLabel})
                  </p>
                  <p className="text-[11px] text-[#556B82] dark:text-slate-400">
                    Finance Assistant role provides firm-wide statistical aggregates, branch metrics, requisition approvals, and financial disbursement reports without exposing individual case record particulars.
                  </p>
                </div>
              ) : upcomingCasesRows.length === 0 ? (
                <div className="px-5 py-8 text-center space-y-2.5">
                  <p className="text-xs font-semibold text-[#1D2D3E] dark:text-white">
                    No upcoming hearing dates scheduled for {activeBranchLabel}.
                  </p>
                  {canCreateNewCase && (
                    <button
                      type="button"
                      onClick={triggerNewCase}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition-colors duration-150 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>New Case File</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
                  {upcomingCasesRows.map((row) => (
                    <button
                      key={row.id}
                      type="button"
                      onClick={() => {
                        if (row.rawCase) setSelectedCase(row.rawCase);
                        else if (row.isMortgage) setActiveTab('mortgages');
                      }}
                      className="group w-full text-left px-4 py-3 hover:bg-[#EBF5FF]/60 dark:hover:bg-[#0070F2]/12 transition-colors duration-150 cursor-pointer space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {row.isMortgage && <Landmark className="w-3.5 h-3.5 text-[#0070F2] shrink-0" />}
                          <span className="font-mono text-[11px] font-semibold text-[#0057D2] dark:text-[#4DB1FF] tabular-nums truncate">
                            {row.code}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[#EBF5FF] group-hover:bg-[#0070F2] text-[#0057D2] group-hover:text-white dark:bg-[#242C35] dark:text-[#4DB1FF] font-mono text-[10px] font-semibold transition-colors shrink-0">
                            {row.branchCode}
                          </span>
                        </div>
                        <span className="text-[11px] font-semibold tabular-nums text-[#1D2D3E] dark:text-slate-200 shrink-0">
                          {row.nextDateLabel}
                        </span>
                      </div>
                      <p className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 group-hover:text-[#0070F2] dark:group-hover:text-white truncate transition-colors">
                        {row.title}
                      </p>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#556B82] dark:text-slate-400">
                        <span className="truncate">{row.client}</span>
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#F5F6F7] dark:bg-[#242C35] text-[#1D2D3E] dark:text-slate-200 border border-[#D9DFE6] dark:border-[#2E3742] truncate max-w-[130px] shrink-0">
                          {row.stage}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              <div className="px-4 py-2.5 border-t border-[#E5E8EC] dark:border-[#2E3742] bg-[#FAFBFC] dark:bg-[#1A2026] flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#556B82] dark:text-slate-400 truncate">
                  <strong className="text-[#1D2D3E] dark:text-white tabular-nums">
                    {searchMatchedDocuments.length}
                  </strong>{' '}
                  indexed docs &amp; firm guides
                </span>
                <button
                  type="button"
                  onClick={() => setSlot7Tab('documents')}
                  className="text-[11px] font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline shrink-0 cursor-pointer"
                >
                  Open Docs →
                </button>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] flex-1 flex flex-col justify-between">
              <div>
                <div className="px-4 py-2 bg-[#FAFBFC] dark:bg-[#1A2026] border-b border-[#E5E8EC] dark:border-[#2E3742]">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-slate-400">
                    Recent Registry Documents
                  </span>
                </div>
                {isOnlyFinanceAssistant ? (
                  <div className="px-4 py-3 text-xs text-[#556B82] dark:text-slate-400">
                    <span className="font-semibold text-[#1D2D3E] dark:text-white tabular-nums">
                      {searchMatchedDocuments.length}
                    </span>{' '}
                    indexed document(s) in {activeBranchLabel} custody registry.
                  </div>
                ) : recentIndexedDocuments.length === 0 ? (
                  <div className="px-4 py-3 text-xs text-[#556B82] dark:text-slate-400">
                    No indexed registry filings found for {activeBranchLabel}.
                  </div>
                ) : (
                  <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
                    {recentIndexedDocuments.map(({ doc, linkedCase }) => (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => {
                          if (linkedCase) setSelectedCase(linkedCase);
                          else if (isSuperAdmin || isManagingPartnerRole) {
                            if (onOpenDocuments) onOpenDocuments();
                            else setActiveTab('documents');
                          } else {
                            openQuickModal('document');
                          }
                        }}
                        className="w-full text-left px-4 py-2.5 hover:bg-[#EBF5FF]/60 dark:hover:bg-[#0070F2]/12 transition-colors duration-150 cursor-pointer flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 truncate">
                            {doc.title}
                          </p>
                          <p className="text-[11px] text-[#556B82] dark:text-slate-400 truncate mt-0.5">
                            {doc.documentType}
                            {doc.suitNumber ? ` · ${doc.suitNumber}` : ''}
                          </p>
                        </div>
                        <span className="px-1.5 py-0.5 rounded bg-[#F5F6F7] dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742] font-mono text-[10px] font-semibold uppercase text-[#556B82] dark:text-slate-300 shrink-0">
                          {doc.fileFormat || 'pdf'}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <div className="px-4 py-2 bg-[#FAFBFC] dark:bg-[#1A2026] border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center gap-1.5">
                  <BookOpen className="w-3 h-3 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-slate-400">
                    Firm Guidelines &amp; Templates
                  </span>
                </div>
                <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
                  {[
                    {
                      id: 'tpl-litigation',
                      title: 'Litigation Filing & Pleadings Template',
                      tag: 'Template',
                      onClick: () =>
                        isOnlyFinanceAssistant
                          ? setActiveTab('announcements')
                          : openQuickModal('document'),
                    },
                    {
                      id: 'tpl-requisition',
                      title: 'eRequisition & Expense Authorization Guide',
                      tag: 'Policy',
                      onClick: () => openQuickModal('requisition'),
                    },
                    {
                      id: 'tpl-hr-leave',
                      title: 'Staff Leave & HR Handbook Guidelines',
                      tag: 'SOP',
                      onClick: () =>
                        canAccessHr
                          ? onOpenHrModule
                            ? onOpenHrModule()
                            : setActiveTab('hr')
                          : openQuickModal('leave'),
                    },
                  ].map((guide) => (
                    <button
                      key={guide.id}
                      type="button"
                      onClick={guide.onClick}
                      className="w-full text-left px-4 py-2.5 hover:bg-[#F5F6F7] dark:hover:bg-[#242C35]/70 transition-colors duration-150 cursor-pointer flex items-center justify-between gap-2"
                    >
                      <span className="text-xs font-medium text-[#1D2D3E] dark:text-slate-200 truncate">
                        {guide.title}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0057D2] dark:text-[#4DB1FF] text-[10px] font-semibold shrink-0">
                        {guide.tag}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* SLOT 8 (Row 3, Middle): Firm Announcements */}
        <div className="rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_3px_rgba(29,45,62,0.04)] overflow-hidden flex flex-col h-full">
          <div className="px-5 py-3.5 border-b border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/80 dark:bg-[#242C35] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Megaphone className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
              <h2 className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white tracking-tight truncate">
                Firm Announcements
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('announcements')}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0070F2] hover:text-[#0040B0] dark:text-[#4DB1FF] dark:hover:text-white transition-colors shrink-0 cursor-pointer"
            >
              <span>Post / View All</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] flex-1">
            {firmAnnouncements.length === 0 ? (
              <div className="px-5 py-6 text-center text-xs text-[#556B82] dark:text-slate-400">
                No firm announcements posted yet.
              </div>
            ) : (
              firmAnnouncements.slice(0, 3).map((notice) => (
                <article
                  key={notice.id}
                  onClick={() => setActiveTab('announcements')}
                  className={`px-4 py-3.5 space-y-1.5 transition-colors duration-150 cursor-pointer ${
                    notice.pinned
                      ? 'bg-[#EBF5FF]/45 hover:bg-[#EBF5FF]/75 dark:bg-[#0070F2]/10 dark:hover:bg-[#0070F2]/15'
                      : 'hover:bg-[#F5F6F7] dark:hover:bg-[#242C35]/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[10px]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {notice.pinned && (
                        <span className="inline-flex items-center gap-1 font-bold uppercase tracking-wider text-[#0070F2] dark:text-[#4DB1FF] shrink-0">
                          <Pin className="w-2.5 h-2.5" />
                          Pinned
                        </span>
                      )}
                      {notice.pinned && <span aria-hidden="true" className="text-[#C5CED7]">·</span>}
                      {notice.priority === 'Urgent' && (
                        <>
                          <span className="font-bold uppercase tracking-wider text-[#AA0808] dark:text-rose-400 shrink-0">
                            Urgent
                          </span>
                          <span aria-hidden="true" className="text-[#C5CED7]">·</span>
                        </>
                      )}
                      <span className="font-semibold text-[#556B82] dark:text-slate-400 truncate">
                        {notice.category}
                      </span>
                    </div>
                    <span className="text-[#556B82] tabular-nums shrink-0">
                      {formatAnnouncementTimestamp(notice.createdAtIso, notice.date)}
                    </span>
                  </div>
                  <h3 className="font-display text-xs font-bold text-[#1D2D3E] dark:text-white leading-snug">
                    {notice.title}
                  </h3>
                  <p className="text-[11px] text-[#556B82] dark:text-slate-300 leading-relaxed line-clamp-2">
                    {notice.body}
                  </p>
                  <p className="text-[10px] text-[#556B82]/85 dark:text-slate-400 truncate pt-0.5">
                    {notice.issuer} · {notice.branchScope}
                  </p>
                </article>
              ))
            )}
          </div>
        </div>

        {/* SLOT 9 (Row 3, Right): Staff Birthdays & Wishes */}
        <div
          className={`md:col-span-2 lg:col-span-1 rounded-lg border overflow-hidden transition-colors duration-200 flex flex-col h-full ${
            hasBirthdayToday
              ? 'bg-[#EBF5FF]/85 dark:bg-[#0D2137] border-[#60A5FA] dark:border-[#0070F2]/60 ring-1 ring-[#0070F2]/15 shadow-[0_4px_14px_rgba(0,112,242,0.12)]'
              : 'bg-white dark:bg-[#1D232A] border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_3px_rgba(29,45,62,0.04)]'
          }`}
        >
          <div
            className={`px-5 py-3.5 border-b flex items-center justify-between gap-2 ${
              hasBirthdayToday
                ? 'border-[#BFDBFE] dark:border-[#0070F2]/40 bg-[#DBEAFE]/90 dark:bg-[#0070F2]/20'
                : 'border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/80 dark:bg-[#242C35]'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Cake
                className={`w-4 h-4 shrink-0 ${
                  hasBirthdayToday
                    ? 'text-[#0057D2] dark:text-[#60A5FA]'
                    : 'text-[#0070F2] dark:text-[#4DB1FF]'
                }`}
              />
              <h2
                className={`font-display text-sm font-bold tracking-tight truncate ${
                  hasBirthdayToday
                    ? 'text-[#0F2942] dark:text-white'
                    : 'text-[#1D2D3E] dark:text-white'
                }`}
              >
                Staff Birthdays &amp; Wishes
              </h2>
            </div>
            {!hasBirthdayToday && (
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] font-medium text-[#556B82] dark:text-slate-400">
                  Next {UPCOMING_BIRTHDAYS_WINDOW_DAYS} Days
                </span>
              </div>
            )}
          </div>

          <div
            className={`divide-y flex-1 ${
              hasBirthdayToday
                ? 'divide-[#BFDBFE]/80 dark:divide-[#0070F2]/25'
                : 'divide-[#E5E8EC] dark:divide-[#2E3742]'
            }`}
          >
            {displayedCelebrants.length === 0 ? (
              <div className="px-5 py-6 text-center text-xs text-[#556B82] dark:text-slate-400">
                No staff birthdays in the next {UPCOMING_BIRTHDAYS_WINDOW_DAYS} days.
              </div>
            ) : displayedCelebrants.map((celebrant) => {
              const isWishOpen = activeWishId === celebrant.id;
              const isTodayRow = celebrant.isToday;
              return (
                <div
                  key={celebrant.id}
                  className={`p-4 transition-colors duration-150 ${
                    isTodayRow
                      ? 'space-y-3 bg-gradient-to-br from-[#0F2942] via-[#0057D2] to-[#0070F2] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]'
                      : 'space-y-2.5 hover:bg-[#F5F6F7]/75 dark:hover:bg-[#242C35]/50'
                  }`}
                >
                  {isTodayRow && (
                    <div className="space-y-2 pb-2.5 border-b border-white/20">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-white text-[#0057D2] font-display text-xs sm:text-sm font-extrabold uppercase tracking-wider shadow-sm">
                          <Cake className="w-3.5 h-3.5 shrink-0" />
                          Today
                        </span>
                        <span className="text-[11px] font-semibold text-[#D6EAFF] tabular-nums">
                          {celebrant.dateLabel}
                        </span>
                      </div>
                      <p className="font-display text-[15px] font-bold text-white leading-snug">
                        Today we celebrate {celebrant.name}!
                      </p>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-8 h-8 rounded-md text-[11px] font-display font-bold flex items-center justify-center shrink-0 ${
                          isTodayRow
                            ? 'bg-white/20 text-white border border-white/30'
                            : 'bg-[#1B2A38] dark:bg-[#0070F2] text-white'
                        }`}
                      >
                        {getInitials(celebrant.name)}
                      </div>
                      <div className="min-w-0">
                        <p
                          className={`text-xs font-bold truncate ${
                            isTodayRow ? 'text-white' : 'text-[#1D2D3E] dark:text-white'
                          }`}
                        >
                          {celebrant.name}
                        </p>
                        <p
                          className={`text-[11px] truncate ${
                            isTodayRow ? 'text-[#D6EAFF]' : 'text-[#556B82] dark:text-slate-400'
                          }`}
                        >
                          <span
                            className={
                              isTodayRow
                                ? 'font-semibold text-white'
                                : celebrant.isWithinThreeDays
                                ? 'font-semibold text-[#0070F2] dark:text-[#4DB1FF]'
                                : ''
                            }
                          >
                            {celebrant.dateLabel}
                          </span>
                          {' · '}
                          {celebrant.role}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setActiveWishId(isWishOpen ? null : celebrant.id);
                        setWishDraft('');
                      }}
                      className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-all duration-150 cursor-pointer shrink-0 ${
                        isTodayRow
                          ? 'bg-white/15 hover:bg-white text-white hover:text-[#0057D2] border-white/35 hover:border-white'
                          : 'bg-white dark:bg-[#242C35] hover:bg-[#0070F2] hover:text-white border-[#BCC6D2] dark:border-[#2E3742] hover:border-[#0070F2] text-[#1D2D3E] dark:text-slate-200'
                      }`}
                    >
                      {isWishOpen ? 'Close' : 'Wish'}
                    </button>
                  </div>

                  {isWishOpen && (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={wishDraft}
                        onChange={(e) => setWishDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleSendBirthdayWish(celebrant);
                          }
                        }}
                        placeholder={`Wish ${celebrant.name.split(' ')[0]}...`}
                        className={`flex-1 h-8 px-2.5 text-xs rounded-md border focus:outline-none focus:ring-2 transition-all duration-150 ${
                          isTodayRow
                            ? 'bg-white/95 border-white/60 text-[#1D2D3E] placeholder:text-[#556B82] focus:border-white focus:ring-white/30'
                            : 'bg-white dark:bg-[#242C35] border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-slate-100 focus:border-[#0070F2] focus:ring-[#0070F2]/15'
                        }`}
                      />
                      <button
                        type="button"
                        disabled={sendingWishId === celebrant.id || !wishDraft.trim()}
                        onClick={() => void handleSendBirthdayWish(celebrant)}
                        className={`h-8 px-2.5 rounded-md disabled:opacity-50 text-xs font-semibold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer shrink-0 ${
                          isTodayRow
                            ? 'bg-white text-[#0057D2] hover:bg-[#EBF5FF]'
                            : 'bg-[#0070F2] hover:bg-[#0057D2] text-white'
                        }`}
                      >
                        {sendingWishId === celebrant.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Send className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  )}

                  {celebrant.wishes.length > 0 && (
                    <div className="space-y-1.5">
                      {celebrant.wishes.slice(0, 2).map((w) => (
                        <div
                          key={w.id}
                          className={`px-2.5 py-1.5 rounded-md border text-[11px] ${
                            isTodayRow
                              ? 'bg-white/15 border-white/25'
                              : 'bg-[#F5F6F7] dark:bg-[#242C35] border-[#E5E8EC] dark:border-[#2E3742]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`font-semibold ${
                                isTodayRow ? 'text-white' : 'text-[#1D2D3E] dark:text-slate-200'
                              }`}
                            >
                              {w.sender}
                            </span>
                            <span
                              className={`text-[10px] tabular-nums ${
                                isTodayRow ? 'text-[#D6EAFF]' : 'text-[#556B82]'
                              }`}
                            >
                              {w.createdAt}
                            </span>
                          </div>
                          <p
                            className={`mt-0.5 ${
                              isTodayRow ? 'text-[#EBF5FF]' : 'text-[#556B82] dark:text-slate-300'
                            }`}
                          >
                            {w.message}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* IN-PLACE QUICK ACTION MODALS */}
      {activeModal && activeModal !== 'leave' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#15222E]/65 backdrop-blur-xs"
          onClick={() => setActiveModal(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className={`w-full ${
              activeModal === 'requisition' ? 'max-w-2xl' : 'max-w-lg'
            } max-h-[90vh] overflow-y-auto rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-2xl`}
          >
            {activeModal === 'requisition' && (
              <div>
                <div className="px-5 py-3.5 border-b border-[#D9DFE6] dark:border-[#2E3742] flex items-center justify-between sticky top-0 z-10 bg-white dark:bg-[#1D232A]">
                  <div className="flex items-center gap-2">
                    <Banknote className="w-4 h-4 text-[#0070F2]" />
                    <h3 className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white">
                      MK eRequisition
                    </h3>
                  </div>
                  <div className="flex items-center gap-2">
                    {(canAccessCashRequisitions || canAccessHr) && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveModal(null);
                          if (onOpenCashRequisitions) {
                            onOpenCashRequisitions();
                          } else if (canAccessCashRequisitions) {
                            setActiveTab('cash_requisitions');
                          } else if (canAccessHr) {
                            if (typeof window !== 'undefined') {
                              window.dispatchEvent(
                                new CustomEvent('mk_open_hr_subtab', { detail: 'erequisition' })
                              );
                            }
                            setActiveTab('hr');
                          }
                        }}
                        className="text-xs font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer"
                      >
                        All eRequisitions →
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveModal(null)}
                      className="p-1.5 rounded-lg text-[#556B82] hover:text-[#0070F2] cursor-pointer"
                      aria-label="Close modal"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <div className="p-4 sm:p-5">
                  <MkERequisitionForm
                    compact={true}
                    requesterName={effectiveUser?.name || 'Firm Staff'}
                    requesterRole={resolveRoleDisplayTitle(
                      effectiveUser?.role,
                      effectiveUser?.roleTitle,
                      effectiveUser?.roleId,
                      'Firm Staff'
                    )}
                    requesterId={effectiveUser?.id || effectiveUser?.employeeId || undefined}
                    requesterEmail={effectiveUser?.email || undefined}
                    branchId={effectiveUser?.branchId || (effectiveUser as any)?.branch_id || undefined}
                    branch={activeBranchLabel}
                    directoryUsers={availableUsers}
                    standardItems={systemSettings?.requisitionSettings?.standardItems}
                    onSubmit={handleSubmitRequisition}
                    onCancel={() => setActiveModal(null)}
                  />
                </div>
              </div>
            )}

            {activeModal === 'document' && (
              <form onSubmit={handleSubmitDocument}>
                <div className="px-5 py-4 border-b border-[#D9DFE6] dark:border-[#2E3742] flex items-center justify-between">
                  <h3 className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white">
                    Upload Document to Registry
                  </h3>
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="p-1.5 rounded-lg text-[#556B82] hover:text-[#0070F2] cursor-pointer"
                    aria-label="Close modal"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="p-5 space-y-4 text-xs">
                  <div>
                    <label className="block font-semibold text-[#1D2D3E] dark:text-slate-300 mb-1.5">
                      Linked Matter
                    </label>
                    <select
                      value={docCaseId}
                      onChange={(e) => setDocCaseId(e.target.value)}
                      className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742]"
                    >
                      {cases.slice(0, 60).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.suitNumber || c.firmRefNumber} — {c.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block font-semibold text-[#1D2D3E] dark:text-slate-300 mb-1.5">
                        Document Title
                      </label>
                      <input
                        type="text"
                        required
                        value={docTitle}
                        onChange={(e) => setDocTitle(e.target.value)}
                        placeholder="e.g. Affidavit in Reply"
                        className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742]"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-[#1D2D3E] dark:text-slate-300 mb-1.5">
                        Category
                      </label>
                      <select
                        value={docType}
                        onChange={(e) => setDocType(e.target.value as PleadingDocument['documentType'])}
                        className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742]"
                      >
                        <option value="Legal Submissions">Legal Submissions</option>
                        <option value="Plaint">Plaint</option>
                        <option value="Written Statement of Defense">Written Statement of Defense</option>
                        <option value="Affidavit">Affidavit</option>
                        <option value="Court Order">Court Order</option>
                        <option value="Trial Bundle">Trial Bundle</option>
                        <option value="Exhibit">Exhibit</option>
                        <option value="Correspondence">Correspondence</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block font-semibold text-[#1D2D3E] dark:text-slate-300 mb-1.5">
                      Attach File (Optional)
                    </label>
                    <input
                      type="file"
                      accept=".pdf,.doc,.docx,.xlsx,.xls,.png,.jpg"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          setDocFileName(file.name);
                          const kb = file.size / 1024;
                          setDocFileSize(kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(kb))} KB`);
                          if (!docTitle.trim()) setDocTitle(file.name.replace(/\.[^.]+$/, ''));
                        }
                      }}
                      className="w-full text-xs text-[#556B82] dark:text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-[#EBF5FF] file:text-[#0057D2] cursor-pointer"
                    />
                  </div>
                </div>
                <div className="px-5 py-3.5 bg-[#F5F6F7] dark:bg-[#242C35] border-t border-[#D9DFE6] dark:border-[#2E3742] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-9 px-3.5 rounded-lg border border-[#BCC6D2] bg-white dark:bg-[#1D232A] text-xs font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="h-9 px-4 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold cursor-pointer"
                  >
                    Index Document
                  </button>
                </div>
              </form>
            )}

            {activeModal === 'note' && (
              <form onSubmit={handleSubmitCaseNote}>
                <div className="px-5 py-4 border-b border-[#D9DFE6] dark:border-[#2E3742] flex items-center justify-between">
                  <h3 className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white">
                    New Case Note
                  </h3>
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="p-1.5 rounded-lg text-[#556B82] hover:text-[#0070F2] cursor-pointer"
                    aria-label="Close modal"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="p-5 space-y-4 text-xs">
                  <div>
                    <label className="block font-semibold text-[#1D2D3E] dark:text-slate-300 mb-1.5">
                      Matter / Case File
                    </label>
                    <select
                      value={noteCaseId}
                      onChange={(e) => setNoteCaseId(e.target.value)}
                      className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742]"
                    >
                      {cases.slice(0, 60).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.suitNumber || c.firmRefNumber} — {c.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-[#1D2D3E] dark:text-slate-300 mb-1.5">
                      Category
                    </label>
                    <select
                      value={noteCategory}
                      onChange={(e) => setNoteCategory(e.target.value as ProgressiveNote['category'])}
                      className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742]"
                    >
                      <option value="Court Milestone">Court Milestone</option>
                      <option value="Client Communication">Client Communication</option>
                      <option value="Strategy">Strategy</option>
                      <option value="Registry & Filing">Registry &amp; Filing</option>
                      <option value="Settlement / Recovery">Settlement / Recovery</option>
                      <option value="General">General</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-[#1D2D3E] dark:text-slate-300 mb-1.5">
                      Note Details
                    </label>
                    <textarea
                      rows={4}
                      required
                      value={noteContent}
                      onChange={(e) => setNoteContent(e.target.value)}
                      placeholder="Record court directions, client instructions, or procedural updates..."
                      className="w-full p-3 rounded-md bg-white dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742]"
                    />
                  </div>
                </div>
                <div className="px-5 py-3.5 bg-[#F5F6F7] dark:bg-[#242C35] border-t border-[#D9DFE6] dark:border-[#2E3742] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-9 px-3.5 rounded-lg border border-[#BCC6D2] bg-white dark:bg-[#1D232A] text-xs font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submittingNote}
                    className="h-9 px-4 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                  >
                    {submittingNote ? 'Saving...' : 'Save Note'}
                  </button>
                </div>
              </form>
            )}

          </div>
        </div>
      )}

      <ProgressiveLeaveRequestModal
        isOpen={activeModal === 'leave'}
        title="Request Leave"
        subtitle="Verify your leave balance and submit your leave request"
        submitLabel="Submit Leave Request"
        onClose={() => setActiveModal(null)}
        onSubmit={handleSubmitLeaveRequest}
        fixedRequester={{
          id:
            effectiveUser?.employeeId ||
            effectiveUser?.employee_id ||
            effectiveUser?.id ||
            'me',
          userId: effectiveUser?.id || null,
          employeeId:
            effectiveUser?.employeeId || effectiveUser?.employee_id || null,
          email: effectiveUser?.email || '',
          name: effectiveUser?.name || 'Firm Staff',
          department: effectiveUser?.branchName || 'Kampala HQ',
          jobTitle: effectiveUser?.roleTitle || effectiveUser?.role || 'Staff',
        }}
        leaveTypes={leaveTypePolicies}
        leaveRequests={myLeaveHistory}
        snapshots={myLeaveSnapshots}
        configuredHolidays={systemSettings?.publicHolidays}
        unifiedStaffDirectory={unifiedStaffDirectory}
        requireReason={true}
        submitting={submittingLeave}
      />
    </div>
  );
};

export default StaffDashboard;
