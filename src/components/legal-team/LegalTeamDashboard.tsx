import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { useApp } from '../../context/AppContext';
import { getEffectiveUser, isUserAdmin } from '../../lib/supabase';
import {
  submitLeaveRequest,
  getStaffLeaveBalances,
  isAdminFinanceAssistantUser,
  isHrManagerUser,
  isManagingPartnerUser,
  isSuperAdminUser,
  type StaffLeaveBalance,
} from '../../lib/hrSupabase';
import {
  pb,
  isValidPocketBaseId,
  safePbGetFullList,
  safePbCreate,
} from '../../lib/pocketbase';
import {
  STAFF_EMPLOYEES_UPDATED_EVENT,
  isPlaceholderFirmStaffName,
  isPlaceholderFirmStaffRecord,
  resolveSafeFullName,
} from '../../lib/staffEmployeeLink';
import { resolveCanonicalRoleMeta, resolveRoleDisplayTitle } from '../../types';
import { showCleanMessage } from '../../utils/notification';
import {
  calculateUgandaLeaveBreakdown,
  calculateUgandaWorkingDays,
} from '../../utils/ugandaHolidays';
import { extractDobFromRecord } from '../../utils/dob';
import { computeEatBirthdayStatus } from '../../utils/monthlyBirthdayCache';
import {
  calculateWorkingDaysInYear,
  checkLeaveBalanceWarning,
  findMatchingInitialAllocation,
  getCurrentEatIsoDate,
  getCurrentEatYear,
  getMatchingLeaveAdjustments,
  isAnnualLeaveType,
  LEAVE_ADJUSTMENTS_UPDATED_EVENT,
  LEAVE_SNAPSHOTS_UPDATED_EVENT,
  LEAVE_TYPES_UPDATED_EVENT,
  loadInitialLeaveAllocations,
  loadLeaveBalanceAdjustments,
  loadLeaveTypes,
  loadLeaveYearSnapshots,
  readCachedInitialLeaveAllocations,
  readCachedLeaveBalanceAdjustments,
  readCachedLeaveTypes,
  readCachedLeaveYearSnapshots,
  type LeaveBalanceAdjustmentRecord,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
  type StaffInitialLeaveAllocationRecord,
} from '../../utils/leavePolicy';
import {
  StaffMemberWorkspace,
  type WorkspaceStaffProfile,
} from './StaffMemberWorkspace';
import type { CashRequisitionItem } from '../../lib/cashRequisitionStore';
import { caseMatchesStaffMember } from '../../utils/staffCaseMatching';
import { INITIAL_APPROVAL_ITEMS, type ApprovalWorkflowItem } from '../ErpWorkspaceViews';
import {
  loadUnifiedDirectory,
  readCachedUnifiedDirectory,
  type UnifiedStaffMember,
} from '../../lib/staffDirectory';
import {
  assertCanReviewLeave,
  buildHrisLeaveStatusMessage,
  canActorReviewFinal,
  canActorReviewLevel1,
  canActorRouteLevel1,
  canActorViewAllLeaveRequests,
  checkActiveLeaveRequestRestriction,
  decideLeaveFinal,
  extractCleanLeaveReason,
  formatLeaveExclusionsClause,
  getLeaveAssignedApproverName,
  getLeaveDisplayStatus,
  isLeaveFullyApproved,
  isLeaveRequester,
  LEAVE_STATUS_CHANGED_EVENT,
  LEAVE_WORKFLOW_UPDATED_EVENT,
  loadAllLeaveRequestsMerged,
  normalizeLeaveCalendarDate,
  normalizeLeaveRecord,
  resolveLeaveAttachment,
  submitLeaveWorkflowSubmission,
} from '../../lib/leaveWorkflow';
import { LeaveReviewModal } from '../leave/LeaveReviewModal';
import {
  ProgressiveLeaveRequestModal,
  type LeaveModalStaffOption,
  type ProgressiveLeaveSubmitPayload,
} from '../leave/ProgressiveLeaveRequestModal';
import {
  CalendarDays,
  Plus,
  Users,
  ListChecks,
  CalendarClock,
  Gift,
  Mail,
  Send,
  X,
  CheckCircle2,
  XCircle,
  Building2,
  Briefcase,
  Loader2,
  Trash2,
  LayoutList,
  Columns3,
  Cake,
  Search,
  RefreshCw,
  ChevronRight,
  Paperclip,
} from 'lucide-react';

export interface LegalTeamDashboardProps {
  /** Controlled search query synced with DashboardLayout sticky top header */
  searchQuery?: string;
  /** Shared firm approval workflow items */
  approvals?: ApprovalWorkflowItem[];
  /** Live cash requisitions synced with PocketBase */
  requisitions?: CashRequisitionItem[];
  onDecideApproval?: (id: string, decision: 'Approved' | 'Rejected') => void;
}

type StaffSubTab = 'directory' | 'tasks' | 'leaves';
type TaskStatus = 'Todo' | 'In Progress' | 'Completed';
type TaskPriority = 'URGENT' | 'HIGH' | 'MEDIUM';

interface DelegatedTask {
  id: string;
  priority: TaskPriority;
  title: string;
  caseCode: string;
  assignee: string;
  assigneeEmail?: string;
  branchName?: string;
  dueDate: string;
  status: TaskStatus;
}

interface LeaveRequestRecord {
  id: string;
  collectionId?: string;
  collectionName?: string;
  employee_id: string;
  employeeName: string;
  employeeEmail: string;
  branchName: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  days: number;
  reason: string;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';
  created_at: string;
  persistedInSupabase?: boolean;
  supporting_document?: string | string[] | null;
  attachment?: string | string[] | null;
  attachment_name?: string | null;
  attachment_size?: number | null;
  attachment_url?: string | null;
  attachmentName?: string | null;
  attachmentSize?: number | null;
  attachmentUrl?: string | null;
}

interface StaffMemberCardData {
  id: string;
  name: string;
  email: string;
  phone?: string;
  roleTitle: string;
  role: string;
  branchId: string;
  branchName: string;
  avatarUrl?: string;
  isActive: boolean;
  statusLabel?: string;
  isCurrentUser: boolean;
  assignedCasesCount: number;
  annualEntitlement: number;
  usedLeaveDays: number;
  pendingLeaveDays: number;
  otherLeaveDays: number;
  leaveRemaining: number;
  leaveRemainingPercent: number;
  dateOfBirth?: string | null;
  joinedAt?: string | null;
  birthdayEligible: boolean;
  birthdayLabel?: string;
  isUuid: boolean;
}

// PocketBase ID validation provided via isValidPocketBaseId
const TASKS_STORAGE_KEY = 'mk_staff_dashboard_tasks_v1';
const LOCAL_LEAVES_STORAGE_KEY = 'mk_staff_leave_requests_v1';
const LOCAL_WISHES_STORAGE_KEY = 'mk_staff_dashboard_wishes_v1';
const LOCAL_HR_OVERRIDES_KEY = 'mk_hr_employee_overrides_v1';

const LEGACY_DEMO_TASK_IDS = new Set(['tsk-1', 'tsk-2', 'tsk-3', 'tsk-4', 'tsk-5']);

const DEFAULT_TASKS: DelegatedTask[] = [];

const INITIAL_LEAVE_REQUESTS: LeaveRequestRecord[] = [
  {
    id: 'lv-seed-1',
    employee_id: 'seed-emp-1',
    employeeName: 'Lilian Kobusinge',
    employeeEmail: 'lilian.kobusinge@mkadvocates.ug',
    branchName: 'Kampala Central (Head Office)',
    leave_type: 'Annual Leave',
    start_date: '2026-12-07',
    end_date: '2026-12-11',
    days: 5,
    reason: 'Scheduled year-end family travel (all Commercial Court briefs handed over).',
    status: 'Pending',
    created_at: new Date().toISOString(),
  },
  {
    id: 'lv-seed-2',
    employee_id: 'seed-emp-2',
    employeeName: 'Martin Twomo',
    employeeEmail: 'martin.twomo@mkadvocates.ug',
    branchName: 'Fort Portal Branch',
    leave_type: 'Study Leave',
    start_date: '2026-11-26',
    end_date: '2026-11-27',
    days: 2,
    reason: 'Uganda Law Society Continuing Legal Education (CLE) seminar.',
    status: 'Approved',
    created_at: new Date().toISOString(),
  },
];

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

function calcCalendarDays(start: string, end: string, holidays?: any[]): number {
  return calculateUgandaWorkingDays(start, end, holidays);
}

function getNextTaskStatus(current: TaskStatus): TaskStatus {
  if (current === 'Todo') return 'In Progress';
  if (current === 'In Progress') return 'Completed';
  return 'Todo';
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

function persistLocalWish(
  staffId: string,
  wish: { id: string; sender: string; message: string; createdAt: string }
): void {
  if (typeof window === 'undefined') return;
  try {
    const map = readLocalWishes();
    map[staffId] = [wish, ...(map[staffId] || [])];
    window.localStorage.setItem(LOCAL_WISHES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

function isBirthdayUpcomingWithin30Days(dob?: string | null): { eligible: boolean; label: string } {
  const status = computeEatBirthdayStatus(dob, 30);
  if (!status.isValid) return { eligible: false, label: '' };
  return {
    eligible: status.isWithinWindow,
    label: status.isToday ? `${status.formattedDate} (Today)` : status.formattedDate,
  };
}

export const LegalTeamDashboard: React.FC<LegalTeamDashboardProps> = ({
  searchQuery = '',
  approvals = INITIAL_APPROVAL_ITEMS,
  requisitions,
  onDecideApproval,
}) => {
  const { availableUsers, cases, branches, currentUser, selectedBranchFilter, systemSettings } = useApp();
  const configuredHolidays = systemSettings?.publicHolidays;

  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const isAdmin = isUserAdmin(effectiveUser);
  const canViewAllLeaves = useMemo(
    () => Boolean(isAdmin || canActorViewAllLeaveRequests(effectiveUser as any)),
    [isAdmin, effectiveUser]
  );

  // Active sub-tab & selected staff member for dedicated workspace view
  const [activeSubTab, setActiveSubTab] = useState<StaffSubTab>('directory');
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);

  // Live Supabase profiles + HR employee metadata enrichment + individual leave balances
  const [supabaseProfiles, setSupabaseProfiles] = useState<any[]>([]);
  const [employeeDobMap, setEmployeeDobMap] = useState<Record<string, string>>({});
  const [employeePhoneMap, setEmployeePhoneMap] = useState<Record<string, string>>({});
  const [employeeJoinedMap, setEmployeeJoinedMap] = useState<Record<string, string>>({});
  const [fetchedLeaveBalances, setFetchedLeaveBalances] = useState<StaffLeaveBalance[]>([]);
  const [leaveBalancesById, setLeaveBalancesById] = useState<Record<string, StaffLeaveBalance>>({});
  const [leaveBalancesByEmail, setLeaveBalancesByEmail] = useState<Record<string, StaffLeaveBalance>>({});
  const [loadingBalances, setLoadingBalances] = useState(false);
  const [hasCloudLeavesLoaded, setHasCloudLeavesLoaded] = useState(false);
  const [balanceFilter, setBalanceFilter] = useState<'all' | 'healthy' | 'low'>('all');
  const [unifiedStaffDirectory, setUnifiedStaffDirectory] = useState<UnifiedStaffMember[]>(
    () => readCachedUnifiedDirectory() || []
  );
  const [reviewingLeaveId, setReviewingLeaveId] = useState<string | null>(null);
  const [workflowTick, setWorkflowTick] = useState(0);

  // Birthday wishes inline composer state
  const [openWishStaffId, setOpenWishStaffId] = useState<string | null>(null);
  const [wishDraft, setWishDraft] = useState('');
  const [sendingWishId, setSendingWishId] = useState<string | null>(null);
  const [wishesByStaff, setWishesByStaff] = useState<
    Record<string, Array<{ id: string; sender: string; message: string; createdAt: string }>>
  >(() => readLocalWishes());

  // Workflow & Tasks state (shared localStorage key with StaffDashboard Block C)
  const [tasks, setTasks] = useState<DelegatedTask[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const raw = window.localStorage.getItem(TASKS_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed.filter((t: any) => t && !LEGACY_DEMO_TASK_IDS.has(String(t.id)));
          }
        }
      } catch {
        // ignore
      }
    }
    return DEFAULT_TASKS;
  });
  const [taskViewMode, setTaskViewMode] = useState<'list' | 'board'>('list');
  const [taskPriorityFilter, setTaskPriorityFilter] = useState<'ALL' | TaskPriority>('ALL');

  // Leave Management state
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequestRecord[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const raw = window.localStorage.getItem(LOCAL_LEAVES_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        }
      } catch {
        // ignore
      }
    }
    return INITIAL_LEAVE_REQUESTS;
  });

  // Modals: Apply for Leave & Delegate Task
  const [leaveTypes, setLeaveTypes] = useState<LeaveTypePolicy[]>(() => readCachedLeaveTypes());
  const [leaveSnapshots, setLeaveSnapshots] = useState<LeaveYearSnapshotRecord[]>(() =>
    readCachedLeaveYearSnapshots()
  );
  const [initialLeaveAllocations, setInitialLeaveAllocations] = useState<
    StaffInitialLeaveAllocationRecord[]
  >(() => readCachedInitialLeaveAllocations());
  const [leaveBalanceAdjustments, setLeaveBalanceAdjustments] = useState<
    LeaveBalanceAdjustmentRecord[]
  >(() => readCachedLeaveBalanceAdjustments());
  const currentEatYear = useMemo(() => getCurrentEatYear(), []);
  const [isLeaveModalOpen, setIsLeaveModalOpen] = useState(false);
  const [submittingLeave, setSubmittingLeave] = useState(false);
  const [leaveModalStaffId, setLeaveModalStaffId] = useState<string>('');

  const [isDelegateModalOpen, setIsDelegateModalOpen] = useState(false);
  const [taskForm, setTaskForm] = useState({
    title: '',
    priority: 'HIGH' as TaskPriority,
    caseCode: '',
    assignee: '',
    dueDate: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10),
    status: 'Todo' as TaskStatus,
  });

  // Persist tasks and local leaves
  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks));
      } catch {
        // ignore
      }
    }
  }, [tasks]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(LOCAL_LEAVES_STORAGE_KEY, JSON.stringify(leaveRequests));
        window.dispatchEvent(new CustomEvent('mk_leave_status_changed'));
      } catch {
        // ignore
      }
    }
  }, [leaveRequests]);

  // Fetch individual staff leave balances from PocketBase via hrSupabase.getStaffLeaveBalances
  const refreshLeaveBalances = useCallback(async () => {
    setLoadingBalances(true);
    try {
      const [res, typesRes, snapshotsRes, allocsRes, adjRes] = await Promise.all([
        getStaffLeaveBalances({ year: currentEatYear, configuredHolidays }),
        loadLeaveTypes({ forceRefresh: true }),
        loadLeaveYearSnapshots({ forceRefresh: true }),
        loadInitialLeaveAllocations({ forceRefresh: true }).catch(() =>
          readCachedInitialLeaveAllocations()
        ),
        loadLeaveBalanceAdjustments({ forceRefresh: true }).catch(() =>
          readCachedLeaveBalanceAdjustments()
        ),
      ]);
      if (typesRes?.policies) {
        setLeaveTypes(typesRes.policies);
      }
      if (snapshotsRes?.snapshots) {
        setLeaveSnapshots(snapshotsRes.snapshots);
      }
      if (Array.isArray(allocsRes)) {
        setInitialLeaveAllocations(allocsRes);
      }
      if (Array.isArray(adjRes)) {
        setLeaveBalanceAdjustments(adjRes);
      }
      if (res.success) {
        setFetchedLeaveBalances(res.balances);
        setLeaveBalancesById(res.byEmployeeId);
        setLeaveBalancesByEmail(res.byEmail);
      }
    } finally {
      setLoadingBalances(false);
    }
  }, [currentEatYear, configuredHolidays]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePolicyOrSnapshotChanged = () => {
      setLeaveTypes(readCachedLeaveTypes());
      setLeaveSnapshots(readCachedLeaveYearSnapshots());
      setInitialLeaveAllocations(readCachedInitialLeaveAllocations());
      setLeaveBalanceAdjustments(readCachedLeaveBalanceAdjustments());
      void refreshLeaveBalances();
    };
    window.addEventListener(LEAVE_TYPES_UPDATED_EVENT, handlePolicyOrSnapshotChanged);
    window.addEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, handlePolicyOrSnapshotChanged);
    window.addEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, handlePolicyOrSnapshotChanged);
    return () => {
      window.removeEventListener(LEAVE_TYPES_UPDATED_EVENT, handlePolicyOrSnapshotChanged);
      window.removeEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, handlePolicyOrSnapshotChanged);
      window.removeEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, handlePolicyOrSnapshotChanged);
    };
  }, [refreshLeaveBalances]);

  // Fetch live PocketBase users, employee DOBs, leave_requests, and leave balances on mount
  const loadLiveStaffMetadata = useCallback(async () => {
    try {
      const [profilesRes, employeesRes, mergedLeaves, unifiedRes] = await Promise.all([
        safePbGetFullList<any>('users', { pageSize: 150, skipCache: true }),
        safePbGetFullList<any>('employees', { pageSize: 150, skipCache: true }),
        loadAllLeaveRequestsMerged(true).catch(() => []),
        loadUnifiedDirectory({ fallbackUsers: availableUsers }),
        refreshLeaveBalances(),
      ]);
      if (Array.isArray(unifiedRes) && unifiedRes.length > 0) {
        setUnifiedStaffDirectory(unifiedRes);
      }

      if (!profilesRes.error && Array.isArray(profilesRes.data)) {
        setSupabaseProfiles(
          profilesRes.data.map((row: any) => ({
            ...row,
            full_name: resolveSafeFullName({
              full_name: row.full_name,
              name: row.name,
              email: row.email,
            }),
            created_at: row.created_at || row.created,
          }))
        );
      }

      const dobLookup: Record<string, string> = {};
      const phoneLookup: Record<string, string> = {};
      const joinedLookup: Record<string, string> = {};
      if (!employeesRes.error && Array.isArray(employeesRes.data)) {
        employeesRes.data.forEach((emp: any) => {
          const idKey = emp.id ? String(emp.id).toLowerCase() : '';
          const uidKey = emp.user_id ? String(emp.user_id).toLowerCase() : '';
          const emailKey = emp.email ? String(emp.email).trim().toLowerCase() : '';
          const empDob = extractDobFromRecord(emp);
          if (empDob) {
            if (idKey) dobLookup[idKey] = empDob;
            if (uidKey) dobLookup[uidKey] = empDob;
            if (emailKey) dobLookup[emailKey] = empDob;
          }
          if (emp.phone_number) {
            if (idKey) phoneLookup[idKey] = emp.phone_number;
            if (uidKey) phoneLookup[uidKey] = emp.phone_number;
            if (emailKey) phoneLookup[emailKey] = emp.phone_number;
          }
          if (emp.created_at) {
            if (idKey) joinedLookup[idKey] = emp.created_at;
            if (uidKey) joinedLookup[uidKey] = emp.created_at;
            if (emailKey) joinedLookup[emailKey] = emp.created_at;
          }
        });
      }
      if (!profilesRes.error && Array.isArray(profilesRes.data)) {
        profilesRes.data.forEach((p: any) => {
          const idKey = p.id ? String(p.id).toLowerCase() : '';
          const empIdKey = p.employee_id ? String(p.employee_id).toLowerCase() : '';
          const emailKey = p.email ? String(p.email).trim().toLowerCase() : '';
          const profileDob = extractDobFromRecord(p);
          if (profileDob) {
            if (idKey && !dobLookup[idKey]) dobLookup[idKey] = profileDob;
            if (emailKey && !dobLookup[emailKey]) dobLookup[emailKey] = profileDob;
          }
          if (p.created_at) {
            if (idKey && !joinedLookup[idKey]) joinedLookup[idKey] = p.created_at;
            if (emailKey && !joinedLookup[emailKey]) joinedLookup[emailKey] = p.created_at;
          }
          if (empIdKey) {
            if (idKey && !dobLookup[idKey] && dobLookup[empIdKey]) dobLookup[idKey] = dobLookup[empIdKey];
            if (idKey && !phoneLookup[idKey] && phoneLookup[empIdKey]) phoneLookup[idKey] = phoneLookup[empIdKey];
          }
        });
      }
      if (typeof window !== 'undefined') {
        try {
          const rawOv = window.localStorage.getItem(LOCAL_HR_OVERRIDES_KEY);
          if (rawOv) {
            const parsedOv = JSON.parse(rawOv);
            Object.entries(parsedOv).forEach(([k, val]: [string, any]) => {
              const ovDob = extractDobFromRecord(val);
              if (ovDob) dobLookup[k.toLowerCase()] = ovDob;
              if (val?.phone_number) phoneLookup[k.toLowerCase()] = val.phone_number;
            });
          }
        } catch {
          // ignore
        }
      }
      if (Array.isArray(unifiedRes) && unifiedRes.length > 0) {
        unifiedRes.forEach((member) => {
          const memberDob = extractDobFromRecord(member as any);
          if (!memberDob) return;
          const keys = [member.id, member.employeeId, member.userId, member.email]
            .map((k) => String(k || '').trim().toLowerCase())
            .filter(Boolean);
          keys.forEach((k) => {
            if (!dobLookup[k]) dobLookup[k] = memberDob;
          });
        });
      }
      setEmployeeDobMap(dobLookup);
      setEmployeePhoneMap(phoneLookup);
      setEmployeeJoinedMap(joinedLookup);

      if (Array.isArray(mergedLeaves) && mergedLeaves.length > 0) {
        const empById = new Map<string, any>();
        const registerEmp = (record: any, keys: Array<string | null | undefined>) => {
          if (!record) return;
          keys.forEach((rawKey) => {
            const k = String(rawKey || '').trim().toLowerCase();
            if (k && !empById.has(k)) {
              empById.set(k, record);
            }
          });
        };
        (employeesRes.data || []).forEach((e: any) => {
          registerEmp(e, [e?.id, e?.employee_id, e?.user_id, e?.linked_profile_id, e?.email]);
        });
        (profilesRes.data || []).forEach((p: any) => {
          registerEmp(p, [p?.id, p?.employee_id, p?.email]);
        });
        (unifiedRes || []).forEach((m: any) => {
          registerEmp(
            {
              ...m,
              full_name: m.fullName,
              first_name: m.firstName,
              last_name: m.lastName,
              department: m.department || m.branchName,
              branch_name: m.branchName || m.department,
            },
            [m?.id, m?.employeeId, m?.userId, m?.email]
          );
        });
        (availableUsers || []).forEach((u: any) => {
          registerEmp(
            {
              ...u,
              full_name: u.name,
              branch_name: u.branchName,
            },
            [u?.id, u?.employeeId, u?.employee_id, u?.userId, u?.user_id, u?.email]
          );
        });

        const cloudLeaves: LeaveRequestRecord[] = mergedLeaves.map((rawLr: any) => {
          const lr = normalizeLeaveRecord(rawLr);
          const displayStatus = getLeaveDisplayStatus(lr);
          const lookupKeys = [
            lr.employee_id,
            lr.requester_employee_id,
            lr.requester_user_id,
            displayStatus.meta.requesterEmployeeId,
            displayStatus.meta.requesterUserId,
            lr.employee_email,
            lr.requester_email,
            displayStatus.meta.requesterEmail,
          ]
            .map((k) => String(k || '').trim().toLowerCase())
            .filter(Boolean);
          let matched: any;
          for (const key of lookupKeys) {
            matched = empById.get(key);
            if (matched) break;
          }
          const fallbackLrName = String(
            lr.employee_name || lr.requester_name || displayStatus.meta.requesterName || ''
          ).trim();
          const name = matched
            ? resolveSafeFullName({
                full_name: matched.full_name,
                name: matched.name,
                first_name: matched.first_name,
                last_name: matched.last_name,
                email: matched.email,
              })
            : fallbackLrName && !isPlaceholderFirmStaffName(fallbackLrName)
            ? fallbackLrName
            : 'Staff Member';
          const resolvedAtt = resolveLeaveAttachment(lr, displayStatus.meta);
          const normalizedStart = normalizeLeaveCalendarDate(lr.start_date) || lr.start_date;
          const normalizedEnd = normalizeLeaveCalendarDate(lr.end_date) || normalizedStart;
          return {
            ...lr,
            id: lr.id,
            collectionId: lr.collectionId ? String(lr.collectionId) : undefined,
            collectionName: lr.collectionName ? String(lr.collectionName) : 'leave_requests',
            employee_id: lr.employee_id,
            employeeName: name || 'Staff Member',
            employeeEmail:
              matched?.email ||
              lr.employee_email ||
              lr.requester_email ||
              displayStatus.meta.requesterEmail ||
              '',
            branchName:
              matched?.branch_name ||
              matched?.branchName ||
              matched?.branch ||
              matched?.department ||
              lr.branch_name ||
              lr.branch ||
              'Kampala Central (Head Office)',
            leave_type: lr.leave_type || 'Annual Leave',
            start_date: normalizedStart,
            end_date: normalizedEnd,
            days: calcCalendarDays(normalizedStart, normalizedEnd, configuredHolidays),
            reason: extractCleanLeaveReason(lr.reason),
            status: displayStatus.statusBucket,
            created_at: lr.created_at || new Date().toISOString(),
            persistedInSupabase: true,
            supporting_document: lr.supporting_document ?? null,
            attachment: lr.attachment ?? null,
            attachment_name: lr.attachment_name ?? null,
            attachment_size: lr.attachment_size ?? null,
            attachment_url: lr.attachment_url ?? null,
            attachmentName: resolvedAtt?.name || undefined,
            attachmentSize: resolvedAtt?.size ?? undefined,
            attachmentUrl: resolvedAtt?.url || undefined,
          };
        });

        setLeaveRequests((prev) => {
          const cloudIds = new Set(cloudLeaves.map((c) => c.id));
          const localOnly = prev.filter((p) => !p.persistedInSupabase && !cloudIds.has(p.id));
          return [...cloudLeaves, ...localOnly];
        });
        setHasCloudLeavesLoaded(true);
      }
    } catch {
      // gracefully rely on availableUsers + local storage
    }
  }, [refreshLeaveBalances, configuredHolidays, availableUsers]);

  useEffect(() => {
    void loadLiveStaffMetadata();
    if (typeof window === 'undefined') return;
    const handleStaffChange = () => {
      void loadLiveStaffMetadata();
    };
    const handleWorkflowChanged = () => {
      setWorkflowTick((v) => v + 1);
      void loadLiveStaffMetadata();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        handleWorkflowChanged();
      }
    };
    let lastAuthToken = pb.authStore.token || '';
    const unsubAuth = pb.authStore.onChange((token) => {
      if (token && token !== lastAuthToken) {
        lastAuthToken = token;
        void loadLiveStaffMetadata();
      }
    });
    window.addEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleStaffChange);
    window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, handleWorkflowChanged);
    window.addEventListener(LEAVE_STATUS_CHANGED_EVENT, handleWorkflowChanged);
    window.addEventListener('focus', handleWorkflowChanged);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    return () => {
      unsubAuth?.();
      window.removeEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleStaffChange);
      window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, handleWorkflowChanged);
      window.removeEventListener(LEAVE_STATUS_CHANGED_EVENT, handleWorkflowChanged);
      window.removeEventListener('focus', handleWorkflowChanged);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [loadLiveStaffMetadata]);

  // Approved annual, pending annual, and non-annual approved leave days strictly scoped to current EAT calendar year
  const leaveUsageByKey = useMemo(() => {
    const usedAll = new Map<string, number>();
    const pendingAll = new Map<string, number>();
    const otherUsedAll = new Map<string, number>();
    const usedLocalOnly = new Map<string, number>();
    const pendingLocalOnly = new Map<string, number>();
    const otherUsedLocalOnly = new Map<string, number>();

    const addTo = (map: Map<string, number>, key: string, days: number) => {
      if (!key) return;
      map.set(key, (map.get(key) || 0) + days);
    };

    leaveRequests.forEach((l) => {
      // Strictly count only Uganda working days occurring inside currentEatYear (Dec 31 split)
      const d = calculateWorkingDaysInYear(l.start_date, l.end_date, currentEatYear, configuredHolidays);
      if (d <= 0) return;

      const idKey = l.employee_id ? l.employee_id.toLowerCase() : '';
      const emailKey = l.employeeEmail ? l.employeeEmail.trim().toLowerCase() : '';
      const isAnnual = isAnnualLeaveType(l.leave_type, leaveTypes);
      const bucket = getLeaveDisplayStatus(l).statusBucket;

      if (bucket === 'Approved') {
        if (isAnnual) {
          addTo(usedAll, idKey, d);
          addTo(usedAll, emailKey, d);
          if (!l.persistedInSupabase) {
            addTo(usedLocalOnly, idKey, d);
            addTo(usedLocalOnly, emailKey, d);
          }
        } else {
          addTo(otherUsedAll, idKey, d);
          addTo(otherUsedAll, emailKey, d);
          if (!l.persistedInSupabase) {
            addTo(otherUsedLocalOnly, idKey, d);
            addTo(otherUsedLocalOnly, emailKey, d);
          }
        }
      } else if (bucket === 'Pending' && isAnnual) {
        addTo(pendingAll, idKey, d);
        addTo(pendingAll, emailKey, d);
        if (!l.persistedInSupabase) {
          addTo(pendingLocalOnly, idKey, d);
          addTo(pendingLocalOnly, emailKey, d);
        }
      }
    });

    return { usedAll, pendingAll, otherUsedAll, usedLocalOnly, pendingLocalOnly, otherUsedLocalOnly };
  }, [leaveRequests, configuredHolidays, currentEatYear, leaveTypes, workflowTick]);

  // Build unified Staff Directory & Attendance cards
  const allStaffCards = useMemo<StaffMemberCardData[]>(() => {
    const byEmail = new Map<string, any>();
    const noEmail: any[] = [];

    const unifiedByEmail = new Map<string, UnifiedStaffMember>();
    const unifiedById = new Map<string, UnifiedStaffMember>();
    unifiedStaffDirectory.forEach((m) => {
      const em = String(m.email || '').trim().toLowerCase();
      if (em) unifiedByEmail.set(em, m);
      if (m.userId) unifiedById.set(String(m.userId), m);
      if (m.employeeId) unifiedById.set(String(m.employeeId), m);
      if (m.id) unifiedById.set(String(m.id), m);
    });

    const availByEmail = new Map<string, any>();
    const availById = new Map<string, any>();
    availableUsers.forEach((u) => {
      if (isPlaceholderFirmStaffRecord(u)) return;
      const em = String(u?.email || '').trim().toLowerCase();
      if (em) availByEmail.set(em, u);
      if (u?.id) availById.set(String(u.id), u);
    });

    supabaseProfiles.forEach((p) => {
      if (isPlaceholderFirmStaffRecord(p)) return;
      const em = String(p?.email || '').trim().toLowerCase();
      const matchedUnified =
        (em ? unifiedByEmail.get(em) : undefined) ||
        (p?.id ? unifiedById.get(String(p.id)) : undefined);
      const matchedAvail =
        (em ? availByEmail.get(em) : undefined) ||
        (p?.id ? availById.get(String(p.id)) : undefined);

      const rawPRole = String(p?.role || '').trim();
      const rawPRoleId = String(p?.role_id || p?.roleId || '').trim();
      const rawPRoleTitle = String(p?.role_title || p?.roleTitle || '').trim();
      const pHasExplicitNonFallbackRole = Boolean(
        rawPRoleId ||
          (rawPRole &&
            rawPRole.toLowerCase() !== 'lawyer' &&
            rawPRole.toLowerCase() !== 'staff' &&
            rawPRole.toLowerCase() !== 'user')
      );

      const effectiveTitle =
        rawPRoleTitle ||
        matchedUnified?.roleTitle ||
        matchedUnified?.jobTitle ||
        matchedAvail?.roleTitle ||
        '';
      const effectiveRole = pHasExplicitNonFallbackRole
        ? rawPRole
        : (matchedUnified?.role || matchedAvail?.role || rawPRole);
      const effectiveRoleId =
        rawPRoleId || matchedUnified?.roleId || matchedAvail?.roleId || '';
      const resolvedMeta = resolveCanonicalRoleMeta(
        effectiveRole,
        effectiveRoleId,
        Boolean(p?.is_super_admin ?? matchedUnified?.isSuperAdmin ?? matchedAvail?.isSuperAdmin),
        em,
        effectiveTitle
      );
      const resolvedTitle = resolveRoleDisplayTitle(
        resolvedMeta.role,
        effectiveTitle || resolvedMeta.roleTitle,
        resolvedMeta.roleId
      );

      if (em) {
        byEmail.set(em, {
          id: p.id,
          name: resolveSafeFullName({
            full_name: p.full_name,
            name: p.name,
            email: em,
          }),
          email: p.email,
          role: resolvedMeta.role,
          roleId: resolvedMeta.roleId,
          roleTitle: resolvedTitle,
          branchId: p.branch_id || matchedUnified?.branchId || matchedAvail?.branchId || '',
          branchName: p.branch_name || p.branch || matchedUnified?.branchName || matchedAvail?.branchName || 'Kampala Central (Head Office)',
          isSuspended: Boolean(p.is_suspended),
        });
      } else if (p?.id) {
        noEmail.push({
          ...p,
          name: resolveSafeFullName({ full_name: p.full_name, name: p.name }),
          role: resolvedMeta.role,
          roleId: resolvedMeta.roleId,
          roleTitle: resolvedTitle,
        });
      }
    });

    availableUsers.forEach((u) => {
      if (isPlaceholderFirmStaffRecord(u)) return;
      const em = String(u?.email || '').trim().toLowerCase();
      if (em && !byEmail.has(em)) {
        byEmail.set(em, {
          id: u.id,
          name: u.name,
          email: u.email,
          role: u.role,
          roleId: u.roleId,
          roleTitle: resolveRoleDisplayTitle(u.role, u.roleTitle, u.roleId),
          branchId: u.branchId || '',
          branchName: u.branchName || 'Kampala Central (Head Office)',
          avatarUrl: u.avatarUrl,
          isSuspended: Boolean(u.isSuspended),
        });
      }
    });

    // Ensure any real employees fetched via fetchStaffLeaveBalances are included even if not in profiles
    const seenIds = new Set<string>([
      ...Array.from(byEmail.values()).map((v) => String(v.id || '').toLowerCase()),
      ...noEmail.map((v) => String(v.id || '').toLowerCase()),
    ]);
    fetchedLeaveBalances.forEach((bal) => {
      if (isPlaceholderFirmStaffRecord(bal)) return;
      const em = String(bal.email || '').trim().toLowerCase();
      const idKey = String(bal.employee_id || '').trim().toLowerCase();
      const cleanBalName = String(bal.full_name || '').trim();
      if (!em && (!cleanBalName || isPlaceholderFirmStaffName(cleanBalName))) return;
      if (em && byEmail.has(em)) return;
      if (idKey && seenIds.has(idKey)) return;
      const entry = {
        id: bal.employee_id,
        name:
          cleanBalName && !isPlaceholderFirmStaffName(cleanBalName)
            ? cleanBalName
            : em
            ? em.split('@')[0]
            : 'Staff Member',
        email: bal.email || '',
        role: 'lawyer',
        roleTitle: resolveRoleDisplayTitle(undefined, bal.job_title, undefined, 'Firm Staff'),
        branchId: '',
        branchName: bal.department || 'Kampala Central (Head Office)',
        isSuspended: false,
      };
      if (em) {
        byEmail.set(em, entry);
      } else {
        noEmail.push(entry);
      }
      if (idKey) seenIds.add(idKey);
    });

    // Ensure current user is included
    const currentEmail = String(effectiveUser?.email || '').trim().toLowerCase();
    if (currentEmail && !byEmail.has(currentEmail)) {
      byEmail.set(currentEmail, {
        id: effectiveUser?.id || 'current-user',
        name: resolveSafeFullName({ name: effectiveUser?.name, email: effectiveUser?.email }),
        email: effectiveUser?.email,
        role: effectiveUser?.role || 'lawyer',
        roleTitle: resolveRoleDisplayTitle(
          effectiveUser?.role,
          effectiveUser?.roleTitle,
          effectiveUser?.roleId
        ),
        branchId: effectiveUser?.branchId || 'kla-hq',
        branchName: effectiveUser?.branchName || 'Kampala Central (Head Office)',
        isSuspended: false,
      });
    }

    const rawList = [...Array.from(byEmail.values()), ...noEmail];

    return rawList.map((u, idx) => {
      const em = String(u.email || '').trim().toLowerCase();
      const idStr = String(u.id || `staff-${idx}`);
      const isSelf = Boolean(
        (currentEmail && em && currentEmail === em) ||
          (effectiveUser?.id && String(effectiveUser.id) === idStr)
      );

      const empIdKey = String((u as any).employeeId || (u as any).employee_id || '').trim().toLowerCase();
      const userIdKey = String((u as any).userId || (u as any).user_id || '').trim().toLowerCase();
      const dob =
        employeeDobMap[idStr.toLowerCase()] ||
        (empIdKey ? employeeDobMap[empIdKey] : undefined) ||
        (userIdKey ? employeeDobMap[userIdKey] : undefined) ||
        (em ? employeeDobMap[em] : undefined) ||
        extractDobFromRecord(u);
      const bdayMeta = isBirthdayUpcomingWithin30Days(dob);
      // Mark staff with upcoming DOBs (or top 2 featured colleagues when DOBs are not yet filled) as birthday-eligible
      const hasAnyRealDob = Object.keys(employeeDobMap).length > 0;
      const birthdayEligible = hasAnyRealDob ? bdayMeta.eligible : idx < 2;
      const birthdayLabel = bdayMeta.label || (idx === 0 ? 'Birthday Today' : 'Upcoming Birthday');

      const cloudBalance =
        leaveBalancesById[idStr.toLowerCase()] || (em ? leaveBalancesByEmail[em] : undefined);
      const annualPolicy =
        leaveTypes.find((t) => t.code === 'annual' && t.isActive) ||
        leaveTypes.find((t) => t.code === 'annual');
      const standardAnnualDays = annualPolicy?.permittedDays ?? 21;
      const candidateKeys = [
        idStr,
        String((u as any).employeeId || (u as any).employee_id || ''),
        String((u as any).userId || (u as any).user_id || ''),
        em,
      ].filter(Boolean);
      const initialAlloc = findMatchingInitialAllocation(
        initialLeaveAllocations,
        candidateKeys,
        currentEatYear,
        'annual'
      );
      const matchingAdjustments = getMatchingLeaveAdjustments(
        leaveBalanceAdjustments,
        candidateKeys,
        currentEatYear,
        'annual'
      );
      const adjustedDays = matchingAdjustments.reduce(
        (sum, item) => sum + (Number(item.delta_days) || 0),
        0
      );
      const baseAnnualDays = initialAlloc ? initialAlloc.allocated_days : standardAnnualDays;
      const annualEntitlement = Math.max(0, baseAnnualDays + adjustedDays);

      const localOnlyUsed = Math.max(
        leaveUsageByKey.usedLocalOnly.get(idStr.toLowerCase()) || 0,
        em ? leaveUsageByKey.usedLocalOnly.get(em) || 0 : 0
      );
      const localOnlyPending = Math.max(
        leaveUsageByKey.pendingLocalOnly.get(idStr.toLowerCase()) || 0,
        em ? leaveUsageByKey.pendingLocalOnly.get(em) || 0 : 0
      );
      const localOnlyOther = Math.max(
        leaveUsageByKey.otherUsedLocalOnly.get(idStr.toLowerCase()) || 0,
        em ? leaveUsageByKey.otherUsedLocalOnly.get(em) || 0 : 0
      );
      const allUsedFromState = Math.max(
        leaveUsageByKey.usedAll.get(idStr.toLowerCase()) || 0,
        em ? leaveUsageByKey.usedAll.get(em) || 0 : 0
      );
      const allPendingFromState = Math.max(
        leaveUsageByKey.pendingAll.get(idStr.toLowerCase()) || 0,
        em ? leaveUsageByKey.pendingAll.get(em) || 0 : 0
      );
      const allOtherFromState = Math.max(
        leaveUsageByKey.otherUsedAll.get(idStr.toLowerCase()) || 0,
        em ? leaveUsageByKey.otherUsedAll.get(em) || 0 : 0
      );

      // Use authoritative fetched balance merged with local entries; once cloud leaves are hydrated in state,
      // reflect optimistic approvals/rejections immediately without stale counts sticking.
      const usedLeaveDays = hasCloudLeavesLoaded
        ? allUsedFromState
        : cloudBalance
        ? cloudBalance.used_days + localOnlyUsed
        : allUsedFromState;
      const pendingLeaveDays = hasCloudLeavesLoaded
        ? allPendingFromState
        : cloudBalance
        ? cloudBalance.pending_days + localOnlyPending
        : allPendingFromState;
      const otherLeaveDays = hasCloudLeavesLoaded
        ? allOtherFromState
        : cloudBalance
        ? (cloudBalance.other_used_days || 0) + localOnlyOther
        : allOtherFromState;

      const leaveRemaining = Math.max(0, annualEntitlement - usedLeaveDays);
      const leaveRemainingPercent =
        annualEntitlement > 0
          ? Math.min(100, Math.max(0, Math.round((leaveRemaining / annualEntitlement) * 100)))
          : 0;

      const isActive = !u.isSuspended;
      const phone =
        employeePhoneMap[idStr.toLowerCase()] || (em ? employeePhoneMap[em] : undefined);
      const joinedAt =
        employeeJoinedMap[idStr.toLowerCase()] || (em ? employeeJoinedMap[em] : undefined) || null;

      const resolvedEmpId = String((u as any).employeeId || (u as any).employee_id || '').trim() || undefined;
      const resolvedUid = String((u as any).userId || (u as any).user_id || u.id || '').trim() || undefined;
      const assignedCasesCount = cases.filter((c) =>
        caseMatchesStaffMember(c, {
          id: idStr,
          employeeId: resolvedEmpId,
          userId: resolvedUid,
          name: u.name,
          email: u.email,
        })
      ).length;

      const todayIso = getCurrentEatIsoDate();
      const staffKeySet = new Set(
        [idStr, resolvedEmpId, resolvedUid, em]
          .filter(Boolean)
          .map((v) => String(v).trim().toLowerCase())
      );
      const isCurrentlyOnApprovedLeave = leaveRequests.some((lr) => {
        if (!isLeaveFullyApproved(lr)) return false;
        const startIso = normalizeLeaveCalendarDate(lr.start_date);
        const endIso = normalizeLeaveCalendarDate(lr.end_date) || startIso;
        if (!startIso || !endIso || startIso > todayIso || endIso < todayIso) return false;
        const lrKeys = [
          lr.employee_id,
          lr.employeeEmail,
          (lr as any).requester_employee_id,
          (lr as any).requester_user_id,
          (lr as any).requester_email,
        ]
          .filter(Boolean)
          .map((v) => String(v).trim().toLowerCase());
        return lrKeys.some((k) => staffKeySet.has(k));
      });
      const matchedUnifiedForStatus =
        (em ? unifiedByEmail.get(em) : undefined) ||
        unifiedById.get(idStr);
      const unifiedStatusNorm = String(matchedUnifiedForStatus?.status || '').trim().toLowerCase();
      const statusLabel =
        isCurrentlyOnApprovedLeave ||
        unifiedStatusNorm === 'on_leave' ||
        unifiedStatusNorm === 'on leave'
          ? 'On Leave'
          : isActive
          ? 'Active Staff'
          : 'Inactive';

      return {
        id: idStr,
        employeeId: resolvedEmpId,
        userId: resolvedUid,
        name: u.name || (u.email ? String(u.email).split('@')[0] : 'Staff Member'),
        email: u.email || '',
        phone,
        role: u.role || 'lawyer',
        roleTitle: resolveRoleDisplayTitle(u.role, u.roleTitle, u.roleId),
        branchId: u.branchId || '',
        branchName: u.branchName || 'Kampala Central (Head Office)',
        avatarUrl: u.avatarUrl,
        isActive,
        statusLabel,
        isCurrentUser: isSelf,
        assignedCasesCount,
        annualEntitlement,
        usedLeaveDays,
        pendingLeaveDays,
        otherLeaveDays,
        leaveRemaining,
        leaveRemainingPercent,
        dateOfBirth: dob || null,
        joinedAt,
        birthdayEligible,
        birthdayLabel,
        isUuid: isValidPocketBaseId(idStr),
      };
    });
  }, [
    supabaseProfiles,
    unifiedStaffDirectory,
    availableUsers,
    fetchedLeaveBalances,
    effectiveUser,
    employeeDobMap,
    employeePhoneMap,
    employeeJoinedMap,
    leaveBalancesById,
    leaveBalancesByEmail,
    leaveUsageByKey,
    leaveRequests,
    hasCloudLeavesLoaded,
    leaveTypes,
    initialLeaveAllocations,
    leaveBalanceAdjustments,
    cases,
  ]);

  // Resolve active branch filter label
  const activeBranchObj = useMemo(
    () => (selectedBranchFilter && selectedBranchFilter !== 'all' ? branches.find((b) => b.id === selectedBranchFilter) : undefined),
    [selectedBranchFilter, branches]
  );

  const matchesActiveBranch = useCallback(
    (branchId?: string, branchName?: string): boolean => {
      if (!selectedBranchFilter || selectedBranchFilter === 'all') return true;
      const targetName = (activeBranchObj?.name || '').toLowerCase();
      const targetCity = (activeBranchObj?.city || '').toLowerCase();
      const bName = (branchName || '').toLowerCase();
      return (
        Boolean(branchId && branchId === selectedBranchFilter) ||
        Boolean(targetName && bName.includes(targetName)) ||
        Boolean(targetCity && bName.includes(targetCity))
      );
    },
    [selectedBranchFilter, activeBranchObj]
  );

  // Filtered Staff Directory Cards
  const filteredStaff = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allStaffCards.filter((s) => {
      if (!matchesActiveBranch(s.branchId, s.branchName)) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q) ||
        s.roleTitle.toLowerCase().includes(q) ||
        s.branchName.toLowerCase().includes(q)
      );
    });
  }, [allStaffCards, matchesActiveBranch, searchQuery]);

  // Filtered Tasks
  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((t) => {
      if (t.branchName && !matchesActiveBranch(undefined, t.branchName)) return false;
      if (taskPriorityFilter !== 'ALL' && t.priority !== taskPriorityFilter) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.caseCode.toLowerCase().includes(q) ||
        t.assignee.toLowerCase().includes(q) ||
        t.status.toLowerCase().includes(q) ||
        t.priority.toLowerCase().includes(q)
      );
    });
  }, [tasks, matchesActiveBranch, taskPriorityFilter, searchQuery]);

  // Filtered Leave Requests
  const filteredLeaves = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return leaveRequests.filter((l) => {
      if (!canViewAllLeaves && l.branchName && !matchesActiveBranch(undefined, l.branchName)) {
        return false;
      }
      if (!q) return true;
      const display = getLeaveDisplayStatus(l);
      return (
        l.employeeName.toLowerCase().includes(q) ||
        l.employeeEmail.toLowerCase().includes(q) ||
        l.leave_type.toLowerCase().includes(q) ||
        l.reason.toLowerCase().includes(q) ||
        l.status.toLowerCase().includes(q) ||
        display.statusBucket.toLowerCase().includes(q) ||
        display.badgeLabel.toLowerCase().includes(q)
      );
    });
  }, [leaveRequests, canViewAllLeaves, matchesActiveBranch, searchQuery]);

  const pendingLeaveCount = useMemo(
    () => filteredLeaves.filter((l) => getLeaveDisplayStatus(l).statusBucket === 'Pending').length,
    [filteredLeaves, workflowTick]
  );

  const leaveModalStaffOptions: LeaveModalStaffOption[] = useMemo(
    () =>
      allStaffCards.map((s) => ({
        id: s.id,
        userId: (s as any).userId || s.id,
        employeeId: (s as any).employeeId || null,
        email: s.email,
        name: s.name,
        department: s.branchName,
        jobTitle: s.roleTitle,
        subtitle: `${s.leaveRemaining}d annual left`,
      })),
    [allStaffCards]
  );

  const currentActorIdentity = useMemo(
    () =>
      effectiveUser
        ? {
            id: effectiveUser.id,
            userId: effectiveUser.id,
            employeeId: (effectiveUser as any).employeeId || (effectiveUser as any).employee_id || null,
            email: effectiveUser.email,
            name: effectiveUser.name,
            role: (effectiveUser as any).role || null,
            roleId: (effectiveUser as any).roleId || (effectiveUser as any).role_id || null,
            roleTitle: (effectiveUser as any).roleTitle || (effectiveUser as any).role_title || null,
            isLevel1Approver: Boolean(
              (effectiveUser as any).isLevel1Approver ?? (effectiveUser as any).is_level1_approver
            ),
            isLevel2Approver: Boolean(
              (effectiveUser as any).isLevel2Approver ?? (effectiveUser as any).is_level2_approver
            ),
            isFinalApprover: Boolean(
              (effectiveUser as any).isFinalApprover ?? (effectiveUser as any).is_final_approver
            ),
            isSuperAdmin: isSuperAdminUser(effectiveUser as any),
            isManagingPartner: isManagingPartnerUser(effectiveUser as any),
            isHrManager: isHrManagerUser(effectiveUser as any),
            isAdminFinanceAssistant: isAdminFinanceAssistantUser(effectiveUser),
            isBranchAdmin: Boolean((effectiveUser as any).isBranchAdmin),
            branchId: effectiveUser.branchId,
            branchName: effectiveUser.branchName,
          }
        : null,
    [effectiveUser]
  );

  // Handlers
  const openApplyLeaveModal = (preselectedStaffId?: string) => {
    const defaultStaff =
      preselectedStaffId ||
      allStaffCards.find((s) => s.isCurrentUser)?.id ||
      allStaffCards[0]?.id ||
      '';
    setLeaveModalStaffId(defaultStaff);
    setIsLeaveModalOpen(true);
  };

  const openDelegateTaskModal = (preselectedAssignee?: string) => {
    const defaultAssignee =
      preselectedAssignee || allStaffCards[0]?.name || effectiveUser?.name || '';
    const defaultCaseCode = cases[0]?.suitNumber || cases[0]?.firmRefNumber || 'LF-2026-0142';
    setTaskForm({
      title: '',
      priority: 'HIGH',
      caseCode: defaultCaseCode,
      assignee: defaultAssignee,
      dueDate: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10),
      status: 'Todo',
    });
    setIsDelegateModalOpen(true);
  };

  const handleSendBirthdayWish = async (staff: StaffMemberCardData, customMessage?: string) => {
    const msg = (customMessage !== undefined ? customMessage : wishDraft).trim();
    if (!msg) return;
    setSendingWishId(staff.id);

    const newWish = {
      id: `wish-${Date.now()}`,
      sender: effectiveUser?.name || 'Colleague',
      message: msg,
      createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    try {
      let persistedCloud = false;
      if (staff.isUuid) {
        const senderUuid: string | null =
          effectiveUser?.id && isValidPocketBaseId(String(effectiveUser.id))
            ? String(effectiveUser.id)
            : pb.authStore.record?.id || null;
        const { data: inserted, error } = await safePbCreate<any>('birthday_wishes', {
          celebrant_id: staff.id,
          sender_id: senderUuid,
          message: msg,
          wish_year: new Date().getFullYear(),
        });

        if (!error) {
          persistedCloud = true;
          if (inserted?.id) newWish.id = inserted.id;
        }
      }

      if (!persistedCloud) {
        persistLocalWish(staff.id, newWish);
      }

      setWishesByStaff((prev) => ({
        ...prev,
        [staff.id]: [newWish, ...(prev[staff.id] || [])],
      }));
      setWishDraft('');
      setOpenWishStaffId(null);
      showCleanMessage(`Birthday wish sent to ${staff.name}!`, 'success');
    } catch {
      persistLocalWish(staff.id, newWish);
      setWishesByStaff((prev) => ({
        ...prev,
        [staff.id]: [newWish, ...(prev[staff.id] || [])],
      }));
      setWishDraft('');
      setOpenWishStaffId(null);
      showCleanMessage(`Birthday wish posted for ${staff.name}.`, 'success');
    } finally {
      setSendingWishId(null);
    }
  };

  const handleSubmitLeave = async (payload: ProgressiveLeaveSubmitPayload) => {
    const staff = allStaffCards.find((s) => s.id === payload.staffId) || allStaffCards[0];
    if (!staff) {
      showCleanMessage('Please select a staff member.', 'warning');
      return;
    }

    const isSelfRequester = Boolean(
      (staff as any).isCurrentUser ||
        (currentUser?.email && staff.email && currentUser.email.toLowerCase() === staff.email.toLowerCase())
    );
    const activeRestriction = checkActiveLeaveRequestRestriction({
      requester: {
        id: staff.id,
        userId: (staff as any).userId || staff.id,
        employeeId: (staff as any).employeeId || null,
        email: staff.email,
        name: staff.name,
      },
      leaveRequests,
      isSelf: isSelfRequester,
      subjectName: staff.name,
    });
    if (activeRestriction.blocked) {
      const msg =
        activeRestriction.message ||
        'A new leave request cannot be submitted while an active pending or approved leave period exists.';
      showCleanMessage(msg, 'warning');
      throw new Error(msg);
    }

    setSubmittingLeave(true);
    const cleanReason = payload.reason.trim() || 'Requested via Staff Management portal';
    const days = payload.workingDays;

    try {
      const result = await submitLeaveRequest({
        employee_id: staff.id,
        leave_type: payload.leaveType,
        start_date: payload.startDate,
        end_date: payload.endDate,
        reason: cleanReason,
        status: 'Pending',
        employee_name: staff.name,
        employee_email: staff.email,
        job_title: staff.roleTitle,
        department: staff.branchName,
        attachmentFile: payload.attachmentFile,
        attachmentFiles: payload.attachmentFiles,
        configuredHolidays,
      });

      if (!result.success && !result.data && !(result.error && result.error.includes('not yet created'))) {
        const msg = result.error || 'Unable to submit leave request.';
        showCleanMessage(msg, 'warning');
        throw new Error(msg);
      }

      const inserted = result.data;
      const newRecord: LeaveRequestRecord = {
        id: inserted?.id || `lv-${Date.now()}`,
        collectionId: inserted?.collectionId,
        collectionName: inserted?.collectionName || 'leave_requests',
        employee_id: inserted?.employee_id || staff.id,
        employeeName: staff.name,
        employeeEmail: staff.email,
        branchName: staff.branchName,
        leave_type: inserted?.leave_type || payload.leaveType,
        start_date: inserted?.start_date || payload.startDate,
        end_date: inserted?.end_date || payload.endDate,
        days,
        reason: inserted?.reason || cleanReason,
        status:
          inserted?.status === 'Approved' || inserted?.status === 'Rejected'
            ? inserted.status
            : 'Pending',
        created_at: inserted?.created_at || new Date().toISOString(),
        persistedInSupabase: result.persistedInSupabase,
        supporting_document: inserted?.supporting_document ?? null,
        attachment: inserted?.attachment ?? null,
        attachment_name: result.attachmentMeta?.name ?? inserted?.attachment_name ?? null,
        attachment_size: result.attachmentMeta?.size ?? inserted?.attachment_size ?? null,
        attachment_url: result.attachmentMeta?.url ?? inserted?.attachment_url ?? null,
        attachmentName: result.attachmentMeta?.name || undefined,
        attachmentSize: result.attachmentMeta?.size ?? undefined,
        attachmentUrl: result.attachmentMeta?.url || undefined,
      };

      await submitLeaveWorkflowSubmission({
        requestRecord: newRecord,
        requester: {
          id: staff.id,
          userId: (staff as any).userId || staff.id,
          employeeId: (staff as any).employeeId || null,
          email: staff.email,
          name: staff.name,
        },
        level1Approver: payload.approver,
        workingDays: days,
        attachment: result.attachmentMeta || undefined,
      });

      setLeaveRequests((prev) => [newRecord, ...prev]);
      setIsLeaveModalOpen(false);
      setActiveSubTab('leaves');
      if (result.persistedInSupabase) {
        void refreshLeaveBalances();
      }
      showCleanMessage(
        `Leave request submitted for ${staff.name} and routed to ${payload.approver.label}.`,
        'success'
      );
    } catch (err: any) {
      const msg = err?.message || `Unable to submit leave request for ${staff.name}.`;
      showCleanMessage(msg, 'error');
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      setSubmittingLeave(false);
    }
  };

  const handleLeaveStatusChange = async (record: LeaveRequestRecord, nextStatus: 'Approved' | 'Rejected') => {
    const display = getLeaveDisplayStatus(record);
    if (
      display.stage !== 'awaiting_final_approval' ||
      nextStatus === 'Rejected' ||
      !canActorReviewFinal(currentActorIdentity, record)
    ) {
      setReviewingLeaveId(record.id);
      return;
    }

    try {
      assertCanReviewLeave({
        leave: record,
        actor: currentActorIdentity || {},
        stage: 'final',
        allowDirectFinal: true,
      });
    } catch (err: any) {
      showCleanMessage(err?.message || 'Only the assigned final approver can approve this request.', 'error');
      return;
    }

    try {
      await decideLeaveFinal({
        leave: record,
        actor: currentActorIdentity || {},
        decision: 'Approved',
        configuredHolidays,
        allowDirectFinal: true,
      });
    } catch (err: any) {
      showCleanMessage(err?.message || 'Unable to finalize leave approval.', 'warning');
      return;
    }

    setLeaveRequests((prev) =>
      prev.map((l) => (l.id === record.id ? { ...l, status: 'Approved' } : l))
    );
    await refreshLeaveBalances();
    showCleanMessage(
      `${record.employeeName}'s ${record.leave_type} marked as Approved.`,
      'success'
    );
  };

  const handleSubmitDelegatedTask = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = taskForm.title.trim();
    if (!cleanTitle) {
      showCleanMessage('Please enter a task title.', 'warning');
      return;
    }

    const matchedStaff = allStaffCards.find((s) => s.name === taskForm.assignee);
    const newTask: DelegatedTask = {
      id: `tsk-${Date.now()}`,
      priority: taskForm.priority,
      title: cleanTitle,
      caseCode: taskForm.caseCode.trim() || 'LF-2026-GEN',
      assignee: taskForm.assignee || effectiveUser?.name || 'Firm Staff',
      assigneeEmail: matchedStaff?.email,
      branchName: matchedStaff?.branchName || activeBranchObj?.name || effectiveUser?.branchName,
      dueDate: taskForm.dueDate
        ? new Date(taskForm.dueDate).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })
        : 'Upcoming',
      status: taskForm.status,
    };

    setTasks((prev) => [newTask, ...prev]);
    setIsDelegateModalOpen(false);
    setActiveSubTab('tasks');
    showCleanMessage(`Task delegated to ${newTask.assignee}.`, 'success');
  };

  const handleCycleTaskStatus = (taskId: string) => {
    setTasks((prev) =>
      prev.map((t) => (t.id === taskId ? { ...t, status: getNextTaskStatus(t.status) } : t))
    );
  };

  const handleDeleteTask = (taskId: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    showCleanMessage('Task removed from workflow board.', 'info');
  };

  const avatarGradients = [
    'bg-[#1B2A38] border border-[#2B3E50] text-[#4DB1FF]',
    'bg-[#0070F2] border border-[#0057D2] text-white',
    'bg-[#1D2D3E] border border-[#2E3742] text-[#EAECEE]',
    'bg-[#188918] border border-[#147214] text-white',
    'bg-[#24394E] border border-[#2B3E50] text-[#4DB1FF]',
    'bg-[#354A5F] border border-[#2B3E50] text-white',
  ];

  const selectedStaff = useMemo(
    () => (selectedStaffId ? allStaffCards.find((s) => s.id === selectedStaffId) || null : null),
    [selectedStaffId, allStaffCards]
  );

  const openStaffWorkspaceByName = useCallback(
    (nameOrEmail?: string | null) => {
      const target = String(nameOrEmail || '')
        .trim()
        .toLowerCase();
      if (!target) return;
      const found = allStaffCards.find(
        (s) =>
          s.name.trim().toLowerCase() === target ||
          s.email.trim().toLowerCase() === target ||
          s.name.trim().toLowerCase().includes(target) ||
          target.includes(s.name.trim().toLowerCase())
      );
      if (found) {
        setSelectedStaffId(found.id);
      }
    },
    [allStaffCards]
  );

  const selectedWorkspaceProfile: WorkspaceStaffProfile | null = useMemo(() => {
    if (!selectedStaff) return null;
    return {
      id: selectedStaff.id,
      employeeId: (selectedStaff as any).employeeId,
      userId: (selectedStaff as any).userId,
      name: selectedStaff.name,
      email: selectedStaff.email,
      phone: selectedStaff.phone,
      roleTitle: selectedStaff.roleTitle,
      role: selectedStaff.role,
      branchId: selectedStaff.branchId,
      branchName: selectedStaff.branchName,
      avatarUrl: selectedStaff.avatarUrl,
      isActive: selectedStaff.isActive,
      statusLabel: selectedStaff.statusLabel,
      isCurrentUser: selectedStaff.isCurrentUser,
      annualEntitlement: selectedStaff.annualEntitlement,
      usedLeaveDays: selectedStaff.usedLeaveDays,
      pendingLeaveDays: selectedStaff.pendingLeaveDays,
      otherLeaveDays: selectedStaff.otherLeaveDays,
      leaveRemaining: selectedStaff.leaveRemaining,
      leaveRemainingPercent: selectedStaff.leaveRemainingPercent,
      dateOfBirth: selectedStaff.dateOfBirth,
      birthdayEligible: selectedStaff.birthdayEligible,
      birthdayLabel: selectedStaff.birthdayLabel,
      joinedAt: selectedStaff.joinedAt,
      isUuid: selectedStaff.isUuid,
    };
  }, [selectedStaff]);

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {selectedWorkspaceProfile && selectedStaff ? (
        <StaffMemberWorkspace
          staff={selectedWorkspaceProfile}
          onBack={() => setSelectedStaffId(null)}
          tasks={tasks}
          onCycleTaskStatus={handleCycleTaskStatus}
          leaveRequests={leaveRequests}
          onLeaveStatusChange={handleLeaveStatusChange}
          onOpenLeaveReview={(lr) => setReviewingLeaveId(lr.id)}
          approvals={approvals}
          requisitions={requisitions}
          onDecideApproval={onDecideApproval}
          wishes={wishesByStaff[selectedStaff.id] || []}
          onSendWish={(msg) => handleSendBirthdayWish(selectedStaff, msg)}
          onApplyLeave={(staffId) => openApplyLeaveModal(staffId)}
          onDelegateTask={(staffName) => openDelegateTaskModal(staffName)}
        />
      ) : (
      <>
      {/* 1. MODULE HEADER & ACTION BUTTONS */}
      <header className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] tracking-tight">
            Staff Management &amp; Workflow Delegation
          </h1>
          <p className="text-sm text-[#556B82] dark:text-[#8A9DB2]">
            Leave administration, staff directory, task workflows, and staff birthday notifications.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => openApplyLeaveModal()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-[#1D2D3E] dark:text-[#EAECEE] text-xs sm:text-sm font-semibold transition cursor-pointer whitespace-nowrap"
          >
            <CalendarDays className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
            <span>Apply for Leave</span>
          </button>

          <button
            type="button"
            onClick={() => openDelegateTaskModal()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#0070F2] hover:bg-[#0057D2] active:bg-[#0040B0] text-white text-xs sm:text-sm font-semibold transition cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4 text-white shrink-0" />
            <span>Delegate Task</span>
          </button>
        </div>
      </header>

      {/* Active Filter Context Indicator when searching or branch-filtering */}
      {(searchQuery.trim() || (selectedBranchFilter && selectedBranchFilter !== 'all')) && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#556B82] dark:text-[#8A9DB2] bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg px-4 py-2.5">
          {selectedBranchFilter && selectedBranchFilter !== 'all' && (
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Building2 className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF]" />
              Branch Scope: <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">{activeBranchObj?.name || selectedBranchFilter}</strong>
            </span>
          )}
          {searchQuery.trim() && selectedBranchFilter && selectedBranchFilter !== 'all' && <span aria-hidden="true">·</span>}
          {searchQuery.trim() && (
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Search className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF]" />
              Filtering by &ldquo;{searchQuery.trim()}&rdquo;
            </span>
          )}
        </div>
      )}

      {/* 2. SUB-NAVIGATION TABS */}
      <div className="border-b border-[#D9DFE6] dark:border-[#2E3742] flex items-center gap-1 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveSubTab('directory')}
          className={`inline-flex items-center gap-2 px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
            activeSubTab === 'directory'
              ? 'border-[#0070F2] dark:border-[#4DB1FF] text-[#0070F2] dark:text-[#4DB1FF]'
              : 'border-transparent text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
          }`}
        >
          <Users className="w-4 h-4 shrink-0" />
          <span className="tabular-nums">Staff Directory ({filteredStaff.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('tasks')}
          className={`inline-flex items-center gap-2 px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
            activeSubTab === 'tasks'
              ? 'border-[#0070F2] dark:border-[#4DB1FF] text-[#0070F2] dark:text-[#4DB1FF]'
              : 'border-transparent text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
          }`}
        >
          <ListChecks className="w-4 h-4 shrink-0" />
          <span className="tabular-nums">Workflow &amp; Tasks Board ({filteredTasks.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('leaves')}
          className={`inline-flex items-center gap-2 px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
            activeSubTab === 'leaves'
              ? 'border-[#0070F2] dark:border-[#4DB1FF] text-[#0070F2] dark:text-[#4DB1FF]'
              : 'border-transparent text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
          }`}
        >
          <CalendarClock className="w-4 h-4 shrink-0" />
          <span>Leave Management &amp; Balances</span>
          {pendingLeaveCount > 0 && (
            <span className="px-2 py-0.5 rounded-[4px] text-[10px] font-bold bg-[#FFF4E5] dark:bg-[#C35500]/25 text-[#C35500] dark:text-[#FFAC4B] border border-[#FFD6A5] dark:border-[#C35500]/40 tabular-nums">
              {pendingLeaveCount}
            </span>
          )}
        </button>
      </div>

      {/* 3. TAB 1: 2-COLUMN STAFF DIRECTORY & ATTENDANCE CARDS */}
      {activeSubTab === 'directory' && (
        <section>
          {filteredStaff.length === 0 ? (
            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-10 text-center space-y-2">
              <Users className="w-8 h-8 text-[#556B82]/50 mx-auto" />
              <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                No staff members match the active branch or search filter.
              </p>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                Try switching the top branch selector to &ldquo;All Firm Branches&rdquo; or clearing the search query.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {filteredStaff.map((staff, idx) => {
                const isWishOpen = openWishStaffId === staff.id;
                const staffWishes = wishesByStaff[staff.id] || [];
                const gradient = avatarGradients[idx % avatarGradients.length];

                return (
                  <article
                    key={staff.id}
                    onClick={() => setSelectedStaffId(staff.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedStaffId(staff.id);
                      }
                    }}
                    className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 flex flex-col justify-between gap-4 shadow-[0_1px_2px_rgba(29,45,62,0.04)] hover:border-[#0070F2] dark:hover:border-[#4DB1FF] transition cursor-pointer group"
                  >
                    {/* Top Row: Avatar, Name, Role, Branch, Birthday Gift Button */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3.5 min-w-0">
                        {staff.avatarUrl ? (
                          <img
                            src={staff.avatarUrl}
                            alt={staff.name}
                            referrerPolicy="no-referrer"
                            className="w-12 h-12 rounded-lg object-cover shrink-0 border border-[#D9DFE6] dark:border-[#2E3742]"
                          />
                        ) : (
                          <div
                            className={`w-12 h-12 rounded-lg ${gradient} font-bold text-sm flex items-center justify-center shrink-0`}
                          >
                            {getInitials(staff.name)}
                          </div>
                        )}

                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <h3 className="text-base font-bold text-slate-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 transition truncate">
                              {staff.name}
                              {staff.isCurrentUser ? ' (You)' : ''}
                            </h3>
                          </div>
                          <p className="text-xs font-medium text-slate-600 dark:text-slate-300 truncate">
                            {staff.roleTitle}
                          </p>
                          <div className="flex items-center gap-1.5 mt-1 text-xs text-slate-500 dark:text-slate-400">
                            <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">{staff.branchName}</span>
                          </div>
                        </div>
                      </div>

                      <div
                        className="flex items-center gap-1.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {staff.birthdayEligible && (
                          <button
                            type="button"
                            onClick={() => {
                              if (isWishOpen) {
                                setOpenWishStaffId(null);
                                setWishDraft('');
                              } else {
                                setOpenWishStaffId(staff.id);
                                setWishDraft(`Happy Birthday ${staff.name.split(' ')[0]}! Wishing you a wonderful year ahead.`);
                              }
                            }}
                            title={`Send birthday wish (${staff.birthdayLabel || 'Birthday'})`}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer shrink-0 ${
                              isWishOpen
                                ? 'bg-rose-600 text-white border-rose-600'
                                : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800 hover:bg-rose-100'
                            }`}
                          >
                            <Gift className="w-3.5 h-3.5 shrink-0" />
                            <span>{isWishOpen ? 'Close' : 'Wish'}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Inline Birthday Wish Input + Send Action */}
                    {isWishOpen && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-900/60 space-y-2"
                      >
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                          <Cake className="w-3.5 h-3.5" />
                          <span>{staff.birthdayLabel || 'Staff Birthday Celebration'}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={wishDraft}
                            onChange={(e) => setWishDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleSendBirthdayWish(staff);
                              }
                            }}
                            placeholder={`Write a birthday wish for ${staff.name}...`}
                            className="flex-1 bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500"
                          />
                          <button
                            type="button"
                            disabled={sendingWishId === staff.id || !wishDraft.trim()}
                            onClick={() => handleSendBirthdayWish(staff)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold transition cursor-pointer shrink-0"
                          >
                            {sendingWishId === staff.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Send className="w-3.5 h-3.5" />
                            )}
                            <span>Send</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Recent wishes posted on this staff card */}
                    {staffWishes.length > 0 && (
                      <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 space-y-1">
                        {staffWishes.slice(0, 2).map((w) => (
                          <p key={w.id} className="text-xs text-slate-600 dark:text-slate-300">
                            <span className="font-semibold text-slate-900 dark:text-white">{w.sender}:</span> {w.message}{' '}
                            <span className="text-[10px] text-slate-400 tabular-nums">({w.createdAt})</span>
                          </p>
                        ))}
                      </div>
                    )}

                    {/* Staff Summary Metrics Grid (Non-Rate) */}
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Status</p>
                        <p
                          className={`text-xs sm:text-sm font-bold mt-1 truncate ${
                            staff.isActive ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {staff.isActive ? 'Active' : 'Inactive'}
                        </p>
                      </div>

                      <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800">
                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Assigned Cases</p>
                        <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white mt-1 tabular-nums">
                          {staff.assignedCasesCount} {staff.assignedCasesCount === 1 ? 'Matter' : 'Matters'}
                        </p>
                      </div>

                      <div className="p-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/50 col-span-2 sm:col-span-1">
                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Leave Remaining</p>
                        <p className="text-xs sm:text-sm font-bold text-blue-600 dark:text-blue-400 mt-1 tabular-nums">
                          {staff.leaveRemaining} Days
                        </p>
                      </div>
                    </div>

                    {/* Footer Row: Email + Quick Actions */}
                    <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400 min-w-0">
                        <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="truncate">{staff.email}</span>
                      </div>

                      <div
                        className="flex items-center gap-2 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => openDelegateTaskModal(staff.name)}
                          className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                        >
                          Delegate Task
                        </button>
                        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                          ·
                        </span>
                        <button
                          type="button"
                          onClick={() => openApplyLeaveModal(staff.id)}
                          className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                        >
                          Log Leave
                        </button>
                        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                          ·
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedStaffId(staff.id)}
                          className="inline-flex items-center gap-0.5 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          <span>Workspace</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: WORKFLOW & TASKS BOARD */}
      {activeSubTab === 'tasks' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
              {(['ALL', 'URGENT', 'HIGH', 'MEDIUM'] as const).map((prio) => (
                <button
                  key={prio}
                  type="button"
                  onClick={() => setTaskPriorityFilter(prio)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    taskPriorityFilter === prio
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                  }`}
                >
                  {prio}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
              <button
                type="button"
                onClick={() => setTaskViewMode('list')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  taskViewMode === 'list'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <LayoutList className="w-3.5 h-3.5" />
                List
              </button>
              <button
                type="button"
                onClick={() => setTaskViewMode('board')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  taskViewMode === 'board'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Columns3 className="w-3.5 h-3.5" />
                Board
              </button>
            </div>
          </div>

          {taskViewMode === 'list' ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-100 dark:divide-slate-800">
              {filteredTasks.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500">
                  No workflow tasks match the current filter. Click &ldquo;+ Delegate Task&rdquo; to assign one.
                </div>
              ) : (
                filteredTasks.map((task) => {
                  const priorityStyle =
                    task.priority === 'URGENT'
                      ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                      : task.priority === 'HIGH'
                      ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                      : 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800';

                  const statusStyle =
                    task.status === 'Completed'
                      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                      : task.status === 'In Progress'
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700';

                  return (
                    <div
                      key={task.id}
                      className="p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-bold border shrink-0 mt-0.5 ${priorityStyle}`}
                        >
                          {task.priority}
                        </span>
                        <div className="min-w-0 space-y-1">
                          <p
                            className={`text-sm font-semibold ${
                              task.status === 'Completed'
                                ? 'line-through text-slate-400'
                                : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            {task.title}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                            <span className="font-mono font-semibold text-blue-700 dark:text-blue-400">
                              {task.caseCode}
                            </span>
                            <span aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={() => openStaffWorkspaceByName(task.assigneeEmail || task.assignee)}
                              className="font-medium text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 hover:underline cursor-pointer"
                            >
                              {task.assignee}
                            </button>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">Due {task.dueDate}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCycleTaskStatus(task.id)}
                          title="Click to cycle status (Todo → In Progress → Completed)"
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer whitespace-nowrap ${statusStyle}`}
                        >
                          {task.status === 'Completed' && <CheckCircle2 className="w-3.5 h-3.5" />}
                          <span>{task.status}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteTask(task.id)}
                          aria-label="Remove task"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {(['Todo', 'In Progress', 'Completed'] as TaskStatus[]).map((colStatus) => {
                const colTasks = filteredTasks.filter((t) => t.status === colStatus);
                return (
                  <div
                    key={colStatus}
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                      <h3 className="text-xs font-bold text-slate-800 dark:text-slate-200">{colStatus}</h3>
                      <span className="text-xs font-semibold text-slate-400 tabular-nums">{colTasks.length}</span>
                    </div>
                    <div className="space-y-2.5">
                      {colTasks.length === 0 ? (
                        <p className="text-xs text-slate-400 py-6 text-center">No tasks in {colStatus}</p>
                      ) : (
                        colTasks.map((task) => (
                          <div
                            key={task.id}
                            className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10px] font-bold text-blue-700 dark:text-blue-400 font-mono">
                                {task.caseCode}
                              </span>
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                                  task.priority === 'URGENT'
                                    ? 'bg-rose-100 text-rose-700'
                                    : task.priority === 'HIGH'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-blue-100 text-blue-700'
                                }`}
                              >
                                {task.priority}
                              </span>
                            </div>
                            <p className="text-xs font-semibold text-slate-900 dark:text-white leading-snug">
                              {task.title}
                            </p>
                            <div className="flex items-center justify-between pt-1 text-[11px] text-slate-500">
                              <button
                                type="button"
                                onClick={() => openStaffWorkspaceByName(task.assigneeEmail || task.assignee)}
                                className="truncate hover:text-blue-600 dark:hover:text-blue-400 hover:underline cursor-pointer"
                              >
                                {task.assignee}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCycleTaskStatus(task.id)}
                                className="font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer shrink-0"
                              >
                                Move →
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: LEAVE MANAGEMENT & BALANCES */}
      {activeSubTab === 'leaves' && (() => {
        const totalStaffCount = filteredStaff.length;
        const avgRemainingDays =
          totalStaffCount > 0
            ? Math.round(
                (filteredStaff.reduce((acc, s) => acc + s.leaveRemaining, 0) / totalStaffCount) * 10
              ) / 10
            : 0;
        const totalUsedDays = filteredStaff.reduce((acc, s) => acc + s.usedLeaveDays, 0);
        const totalPendingDays = filteredStaff.reduce((acc, s) => acc + s.pendingLeaveDays, 0);

        const displayedBalanceStaff = filteredStaff.filter((s) => {
          if (balanceFilter === 'healthy') return s.leaveRemainingPercent >= 50;
          if (balanceFilter === 'low') return s.leaveRemainingPercent < 50;
          return true;
        });

        return (
          <section className="space-y-6">
            {/* Leave Balance Summary Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Tracked Staff</p>
                <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
                  {totalStaffCount}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">Active annual entitlements</p>
              </div>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Avg. Remaining Leave</p>
                <p className="mt-1 text-2xl font-bold text-blue-600 dark:text-blue-400 tabular-nums">
                  {avgRemainingDays} <span className="text-xs font-semibold text-slate-400">Days</span>
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">Per staff member ({new Date().getFullYear()})</p>
              </div>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Annual Days Used</p>
                <p className="mt-1 text-2xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                  {totalUsedDays} <span className="text-xs font-semibold text-slate-400">Days</span>
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">Approved annual leave</p>
              </div>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Pending Annual Leave</p>
                <p className="mt-1 text-2xl font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                  {totalPendingDays} <span className="text-xs font-semibold text-slate-400">Days</span>
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">Awaiting supervisor sign-off</p>
              </div>
            </div>

            {/* Staff Annual Leave Balances & Progress Bars */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                    Annual Leave Balances ({displayedBalanceStaff.length})
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Individual remaining annual leave days calculated from live HR leave records
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center p-0.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 text-xs">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'healthy', label: 'Healthy ≥50%' },
                        { id: 'low', label: 'Low <50%' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setBalanceFilter(opt.id)}
                        className={`px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer ${
                          balanceFilter === opt.id
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => void refreshLeaveBalances()}
                    disabled={loadingBalances}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingBalances ? 'animate-spin' : ''}`} />
                    {loadingBalances ? 'Refreshing...' : 'Refresh Balances'}
                  </button>
                </div>
              </div>

              {loadingBalances && filteredStaff.length === 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {[0, 1, 2].map((skeleton) => (
                    <div
                      key={skeleton}
                      className="p-4 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-700/80 space-y-3 animate-pulse"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          <div className="w-9 h-9 rounded-full bg-slate-200 dark:bg-slate-700" />
                          <div className="space-y-1.5">
                            <div className="h-3 w-28 rounded bg-slate-200 dark:bg-slate-700" />
                            <div className="h-2.5 w-20 rounded bg-slate-200 dark:bg-slate-700" />
                          </div>
                        </div>
                        <div className="h-4 w-12 rounded bg-slate-200 dark:bg-slate-700" />
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-700" />
                    </div>
                  ))}
                </div>
              ) : displayedBalanceStaff.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  No staff leave balances match the current filter.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {displayedBalanceStaff.map((s, idx) => {
                    const pct = s.leaveRemainingPercent;
                    const barColor =
                      pct >= 50
                        ? 'bg-[#0070F2] dark:bg-[#4DB1FF]'
                        : pct >= 20
                        ? 'bg-[#C35500] dark:bg-[#FFAC4B]'
                        : 'bg-[#AA0808] dark:bg-[#FF7A7A]';
                    const textAccent =
                      pct >= 50
                        ? 'text-[#0070F2] dark:text-[#4DB1FF]'
                        : pct >= 20
                        ? 'text-[#C35500] dark:text-[#FFAC4B]'
                        : 'text-[#AA0808] dark:text-[#FF7A7A]';

                    return (
                      <div
                        key={s.id}
                        className="p-4 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] flex flex-col justify-between gap-3.5"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className={`w-9 h-9 rounded-lg ${
                                avatarGradients[idx % avatarGradients.length]
                              } text-xs font-bold flex items-center justify-center shrink-0`}
                            >
                              {getInitials(s.name)}
                            </div>
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => setSelectedStaffId(s.id)}
                                className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE] hover:text-[#0070F2] dark:hover:text-[#4DB1FF] hover:underline truncate block text-left cursor-pointer"
                              >
                                {s.name}
                              </button>
                              <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] truncate">
                                {s.roleTitle}
                              </p>
                            </div>
                          </div>
                          <div className="text-right shrink-0 tabular-nums">
                            <p className={`text-sm font-bold leading-tight ${textAccent}`}>
                              {s.leaveRemaining}{' '}
                              <span className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2]">
                                / {s.annualEntitlement}d
                              </span>
                            </p>
                            <p className="text-[10px] font-medium text-[#556B82] dark:text-[#8A9DB2]">
                              {pct}% remaining
                            </p>
                          </div>
                        </div>

                        {/* Remaining Annual Leave Progress Bar */}
                        <div className="space-y-1.5">
                          <div
                            role="progressbar"
                            aria-label={`${s.name} remaining annual leave days`}
                            aria-valuenow={s.leaveRemaining}
                            aria-valuemin={0}
                            aria-valuemax={s.annualEntitlement}
                            title={`${s.leaveRemaining} of ${s.annualEntitlement} annual leave days remaining (${pct}%)`}
                            className="h-2.5 w-full rounded-[4px] bg-[#EBEEF2] dark:bg-[#2E3742] overflow-hidden"
                          >
                            <div
                              className={`h-full rounded-[4px] transition-all duration-500 ${barColor}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>

                          <div className="flex items-end justify-between gap-2 text-[11px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                            <div className="space-y-0.5 min-w-0">
                              <p className="text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">
                                <strong className="font-semibold">Annual Leave:</strong>{' '}
                                <span className="font-semibold text-[#0070F2] dark:text-[#4DB1FF]">
                                  {s.leaveRemaining}d available
                                </span>
                                {' · '}
                                <span className="font-semibold text-[#C35500] dark:text-[#FFAC4B]">
                                  {s.pendingLeaveDays}d pending
                                </span>
                                {' · '}
                                <span className="font-semibold text-[#1D2D3E] dark:text-white">
                                  {Math.max(0, s.leaveRemaining - s.pendingLeaveDays)}d remaining after pending
                                </span>
                              </p>
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px]">
                                <span>
                                  Approved: <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">{s.usedLeaveDays}d</strong>
                                </span>
                                {s.otherLeaveDays > 0 && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      Other:{' '}
                                      <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">{s.otherLeaveDays}d</strong>
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => openApplyLeaveModal(s.id)}
                              className="text-[11px] font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer shrink-0"
                            >
                              Apply
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Leave Requests Queue */}
            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
                    Leave Applications &amp; Approvals
                  </h2>
                  <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                    Submit and track annual, sick, and study leave schedules across branches
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openApplyLeaveModal()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-white" />
                  New Application
                </button>
              </div>

              {filteredLeaves.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No leave requests found for the current branch or search filter.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredLeaves.map((lr) => {
                    const display = getLeaveDisplayStatus(lr);
                    const breakdown = calculateUgandaLeaveBreakdown(
                      lr.start_date,
                      lr.end_date,
                      configuredHolidays
                    );
                    const workingDays = breakdown.workingDays;
                    const exclusionsClause = formatLeaveExclusionsClause(
                      breakdown.weekendDays,
                      breakdown.excludedHolidays
                    );
                    const otherLeaves = leaveRequests.filter((other) => other.id !== lr.id);
                    const balCheck = checkLeaveBalanceWarning({
                      employeeId: lr.employee_id,
                      employeeEmail: lr.employeeEmail,
                      leaveTypeName: lr.leave_type,
                      startDate: lr.start_date,
                      endDate: lr.end_date,
                      leaveRequests: otherLeaves,
                      leaveTypes,
                      snapshots: leaveSnapshots,
                      initialAllocations: initialLeaveAllocations,
                      adjustments: leaveBalanceAdjustments,
                      configuredHolidays,
                    });
                    const yearBal =
                      balCheck.yearBreakdowns.find((b) => b.year === currentEatYear) ||
                      balCheck.yearBreakdowns[0] ||
                      null;
                    const projectedRemainingDays = yearBal
                      ? Math.max(0, yearBal.projectedRemaining)
                      : null;
                    const updatedRemainingDays = yearBal
                      ? Math.max(0, yearBal.remainingBeforeRequest - yearBal.requestedDays)
                      : null;
                    const approverName = getLeaveAssignedApproverName(display.meta);
                    const statusMessage = buildHrisLeaveStatusMessage({
                      statusBucket: display.statusBucket,
                      approverName,
                      forwardedByName:
                        display.statusBucket === 'Pending'
                          ? display.meta.forwardedByName || null
                          : null,
                      projectedRemainingDays,
                      updatedRemainingDays,
                      declineReason: display.meta.rejectionReason || null,
                      cancellationReason: display.meta.cancellationReason || null,
                    });
                    const isSelfRequest = isLeaveRequester(currentActorIdentity, lr);
                    const canReview =
                      display.statusBucket === 'Pending' &&
                      !isSelfRequest &&
                      (canActorReviewLevel1(currentActorIdentity, lr) ||
                        canActorRouteLevel1(currentActorIdentity, lr) ||
                        canActorReviewFinal(currentActorIdentity, lr));
                    return (
                      <div
                        key={lr.id}
                        className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <button
                              type="button"
                              onClick={() => openStaffWorkspaceByName(lr.employeeEmail || lr.employeeName)}
                              className="font-bold text-slate-900 dark:text-white hover:text-blue-600 dark:hover:text-blue-400 hover:underline cursor-pointer"
                            >
                              {lr.employeeName}
                            </button>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-blue-700 dark:text-blue-400">{lr.leave_type}</span>
                            <span aria-hidden="true">·</span>
                            <span className="text-slate-500 tabular-nums">
                              {lr.start_date} to {lr.end_date} · {workingDays} day
                              {workingDays === 1 ? '' : 's'} requested
                              {exclusionsClause ? ` ${exclusionsClause}` : ''}
                            </span>
                          </div>
                          {extractCleanLeaveReason(lr.reason) && (
                            <p className="text-xs text-slate-600 dark:text-slate-400">
                              {extractCleanLeaveReason(lr.reason)}
                            </p>
                          )}
                          {(() => {
                            const att = resolveLeaveAttachment(lr);
                            if (!att) return null;
                            return (
                              <div className="pt-0.5">
                                {att.url ? (
                                  <a
                                    href={att.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0070F2] dark:text-[#4DB1FF] hover:underline"
                                  >
                                    <Paperclip className="w-3 h-3 shrink-0" />
                                    <span className="truncate max-w-[240px]">{att.name}</span>
                                  </a>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                                    <Paperclip className="w-3 h-3 shrink-0" />
                                    <span className="truncate max-w-[240px]">{att.name}</span>
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="text-slate-400">{lr.branchName}</span>
                            <span aria-hidden="true" className="text-slate-400">·</span>
                            <span
                              className={`font-medium ${
                                display.statusBucket === 'Approved'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : display.statusBucket === 'Rejected'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : display.statusBucket === 'Cancelled'
                                  ? 'text-slate-500 dark:text-slate-400'
                                  : 'text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {statusMessage}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`px-3 py-1 rounded-full text-xs font-semibold border whitespace-nowrap ${
                              display.statusBucket === 'Approved'
                                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                : display.statusBucket === 'Rejected'
                                ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                                : display.statusBucket === 'Cancelled'
                                ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                                : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                            }`}
                          >
                            {display.badgeLabel}
                          </span>
                          {isSelfRequest && display.statusBucket === 'Pending' && (
                            <button
                              type="button"
                              onClick={() => setReviewingLeaveId(lr.id)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer"
                            >
                              View / Withdraw
                            </button>
                          )}
                          {canReview && (
                            <button
                              type="button"
                              onClick={() => setReviewingLeaveId(lr.id)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {display.stage === 'level1_approved' ? 'Approve / Forward' : 'Review'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        );
      })()}
      </>
      )}

      {/* MODAL: APPLY FOR LEAVE */}
      <ProgressiveLeaveRequestModal
        isOpen={isLeaveModalOpen}
        title="Apply for Leave"
        subtitle="Verify leave balance and submit your leave request"
        submitLabel="Submit Leave Request"
        onClose={() => setIsLeaveModalOpen(false)}
        onSubmit={handleSubmitLeave}
        staffOptions={leaveModalStaffOptions}
        initialStaffId={leaveModalStaffId}
        leaveTypes={leaveTypes}
        leaveRequests={leaveRequests}
        snapshots={leaveSnapshots}
        configuredHolidays={configuredHolidays}
        unifiedStaffDirectory={unifiedStaffDirectory}
        requireReason={true}
        submitting={submittingLeave}
      />

      {/* MODAL: DELEGATE TASK */}
      {isDelegateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#12171C]/65 backdrop-blur-xs">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delegate-task-modal-title"
            className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg max-w-lg w-full p-6 shadow-2xl space-y-5"
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#E5E8EC] dark:border-[#2E3742]">
              <div className="flex items-center gap-2">
                <Briefcase className="w-5 h-5 text-[#0070F2] dark:text-[#4DB1FF]" />
                <h2 id="delegate-task-modal-title" className="text-base font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
                  Delegate Workflow Task
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsDelegateModalOpen(false)}
                className="p-1.5 rounded-md text-[#556B82] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE] cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitDelegatedTask} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1.5">
                  Task Title
                </label>
                <input
                  type="text"
                  required
                  value={taskForm.title}
                  onChange={(e) => setTaskForm((f) => ({ ...f, title: e.target.value }))}
                  placeholder="e.g. Draft Affidavit in Reply & File Commercial Court Bundle"
                  className="w-full px-3.5 py-2 text-sm bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1.5">
                    Assign To
                  </label>
                  <select
                    value={taskForm.assignee}
                    onChange={(e) => setTaskForm((f) => ({ ...f, assignee: e.target.value }))}
                    className="w-full px-3.5 py-2 text-sm bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
                  >
                    {allStaffCards.map((s) => (
                      <option key={s.id} value={s.name}>
                        {s.name} ({s.roleTitle})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1.5">
                    Priority
                  </label>
                  <select
                    value={taskForm.priority}
                    onChange={(e) => setTaskForm((f) => ({ ...f, priority: e.target.value as TaskPriority }))}
                    className="w-full px-3.5 py-2 text-sm bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
                  >
                    <option value="URGENT">URGENT</option>
                    <option value="HIGH">HIGH</option>
                    <option value="MEDIUM">MEDIUM</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1.5">
                    Case File / Doc Code
                  </label>
                  <input
                    type="text"
                    value={taskForm.caseCode}
                    onChange={(e) => setTaskForm((f) => ({ ...f, caseCode: e.target.value }))}
                    placeholder="e.g. LF-2026-0142"
                    className="w-full px-3.5 py-2 text-sm font-mono bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1.5">
                    Due Date
                  </label>
                  <input
                    type="date"
                    required
                    value={taskForm.dueDate}
                    onChange={(e) => setTaskForm((f) => ({ ...f, dueDate: e.target.value }))}
                    className="w-full px-3.5 py-2 text-sm bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsDelegateModalOpen(false)}
                  className="px-4 py-2 rounded-md text-xs font-semibold text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-white" />
                  <span>Delegate Task</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {reviewingLeaveId && (
        <LeaveReviewModal
          leaveId={reviewingLeaveId}
          initialLeave={leaveRequests.find((l) => l.id === reviewingLeaveId) || null}
          onClose={() => setReviewingLeaveId(null)}
          onDecisionComplete={() => {
            setReviewingLeaveId(null);
            void loadLiveStaffMetadata();
          }}
        />
      )}
    </div>
  );
};

export default LegalTeamDashboard;
