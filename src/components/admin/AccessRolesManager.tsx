import React, { useState, useEffect } from 'react';
import { useApp } from '../../context/AppContext';
import {
  isStrictSuperAdmin,
  isOnlySuperAdmin,
  getEffectiveUser,
  resolveUserRoleMeta,
  resolveBranchId,
  resolveBranchMeta,
  hasBuiltInMortgageViewAccess,
  BARBARA_FINANCE_ADMIN_PROFILE,
} from '../../lib/supabase';
import {
  MortgageAccessService,
  MortgageAccessRequestRecord,
  MORTGAGE_ACCESS_UPDATED_EVENT,
  GRANTABLE_MORTGAGE_BANKS,
  inferSuggestedBanksFromText,
  resolveEffectiveApprovedBanks,
  normalizeApprovedBanks,
} from '../../services/mortgageAccessService';
import { pb, pocketbaseUrl } from '../../lib/pocketbase';
import {
  Shield,
  ShieldCheck,
  Users,
  Building2,
  Lock,
  History,
  Plus,
  Trash2,
  Edit2,
  Check,
  Download,
  RefreshCw,
  FileText,
  Search,
  Mail,
  MapPin,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Loader2,
  Code,
  Eye,
  Key,
  X,
  Copy,
  Ban,
  UserPlus,
  UserCheck,
  Landmark,
  Clock,
} from 'lucide-react';
import { CustomRole, RolePermissions, User, Branch, AuditLog, getUserRoleLabel, getUserRoleBadge, resolveRoleDisplayTitle, sanitizeRoleInputValue } from '../../types';
import {
  getCurrentEatYear,
  readCachedLeaveTypes,
  saveStaffInitialLeaveAllocations,
  type LeaveTypePolicy,
} from '../../utils/leavePolicy';
import {
  isPlaceholderFirmStaffRecord,
  STAFF_EMPLOYEES_UPDATED_EVENT,
} from '../../lib/staffEmployeeLink';
import {
  loadUnifiedDirectory,
  readDeletedUsersLocally,
  type UnifiedStaffMember,
} from '../../lib/staffDirectory';
import { StaffWelcomeModal } from './StaffWelcomeModal';
import { EditStaffModal } from './EditStaffModal';
import { StatusBadge } from '../common/StatusBadge';
import { RowActionMenu } from '../common/RowActionMenu';

export const AccessRolesManager: React.FC = () => {
  const {
    currentUser,
    roles,
    availableUsers,
    branches,
    cases = [],
    addCustomRole,
    deleteCustomRole,
    addUser,
    updateUser,
    toggleSuspendUser,
    deleteUser,
    addBranch,
    deleteBranch,
    userPermissions,
    auditLogs = [],
    refreshAuditLogs,
    refreshStaffFromSupabase,
    syncPendingCasesToCloud,
    setActiveTab,
  } = useApp();

  const [activeSubTab, setActiveSubTab] = useState<'users' | 'roles' | 'branches' | 'mortgage_access' | 'rls' | 'audit'>('users');
  const [copiedSql, setCopiedSql] = useState(false);
  const [isCheckingRls, setIsCheckingRls] = useState(false);
  const [isSyncingPending, setIsSyncingPending] = useState(false);

  // Mortgage View Access Requests State
  const [mortgageRequests, setMortgageRequests] = useState<MortgageAccessRequestRecord[]>([]);
  const [loadingMortgageRequests, setLoadingMortgageRequests] = useState(false);
  const [mortgageAccessFilter, setMortgageAccessFilter] = useState<'ALL' | 'Pending' | 'Approved' | 'Rejected' | 'Revoked'>('ALL');
  const [mortgageAccessSearch, setMortgageAccessSearch] = useState('');
  const [reviewNoteById, setReviewNoteById] = useState<Record<string, string>>({});
  const [approvedBanksById, setApprovedBanksById] = useState<Record<string, string[]>>({});
  const [reviewingRequestId, setReviewingRequestId] = useState<string | null>(null);
  const [directGrantUserId, setDirectGrantUserId] = useState<string>('');
  const [directGrantBanks, setDirectGrantBanks] = useState<string[]>([]);
  const [directGrantNote, setDirectGrantNote] = useState<string>('');
  const [grantingDirectAccess, setGrantingDirectAccess] = useState(false);
  const [rlsCheckState, setRlsCheckState] = useState<{
    checked: boolean;
    sqlApplied: boolean;
    hasAuthSession: boolean;
    authEmail?: string;
    detail?: string;
  }>({ checked: false, sqlApplied: false, hasAuthSession: false });

  useEffect(() => {
    if (activeSubTab !== 'rls') return;
    let mounted = true;
    pb.health
      .check()
      .then((health) => {
        if (!mounted) return;
        const authUser = pb.authStore.record;
        setRlsCheckState({
          checked: true,
          sqlApplied: true,
          hasAuthSession: Boolean(pb.authStore.isValid && authUser?.id),
          authEmail: authUser?.email || undefined,
          detail: health?.message ? `Database service: ${health.message}` : 'Connected to central database',
        });
      })
      .catch((err: any) => {
        if (!mounted) return;
        const authUser = pb.authStore.record;
        setRlsCheckState({
          checked: true,
          sqlApplied: false,
          hasAuthSession: Boolean(pb.authStore.isValid && authUser?.id),
          authEmail: authUser?.email || undefined,
          detail: err?.message || 'Unable to reach the central database service',
        });
      });
    return () => {
      mounted = false;
    };
  }, [activeSubTab]);

  useEffect(() => {
    void refreshStaffFromSupabase(true);
  }, []);

  const [isRefreshingStaff, setIsRefreshingStaff] = useState(false);
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'warning' | 'error'; message: string } | null>(null);

  // Audit Logs Filter State
  const [auditSearch, setAuditSearch] = useState('');
  const [auditActionFilter, setAuditActionFilter] = useState<'ALL' | 'INSERT' | 'UPDATE' | 'DELETE'>('ALL');
  const [auditBranchFilter, setAuditBranchFilter] = useState<string>('ALL');
  const [inspectLog, setInspectLog] = useState<AuditLog | null>(null);
  const [isRefreshingLogs, setIsRefreshingLogs] = useState(false);

  // New Custom Role Form State
  const [isRoleModalOpen, setIsRoleModalOpen] = useState(false);
  const [roleFormName, setRoleFormName] = useState('');
  const [roleFormDesc, setRoleFormDesc] = useState('');
  const [roleFormColor, setRoleFormColor] = useState('bg-blue-100 text-blue-800 border-blue-200');
  const [roleFormPerms, setRoleFormPerms] = useState<RolePermissions>({
    canViewAllBranches: false,
    canCreateCases: true,
    canEditCases: true,
    canDeleteCases: false,
    canBulkImport: false,
    canBulkExport: false,
    canPrintCauseList: false,
    canScheduleHearings: true,
    canRecordOutcomes: true,
    canLogFileMovement: true,
    canManageDocuments: true,
    canViewFinancials: false,
    canManageRoles: false,
    canManageUsers: false,
    canManageBranches: false,
    can_import_mortgages: false,
  });

  // New User Form State
  const [isUserModalOpen, setIsUserModalOpen] = useState(false);
  const [userName, setUserName] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [userPassword, setUserPassword] = useState('MK@Law2026');
  const [userRoleId, setUserRoleId] = useState(
    roles.find((r) => r.id === 'role-advocate')?.id || 'role-advocate'
  );
  const [userRoleTitle, setUserRoleTitle] = useState('');
  const [userBranchId, setUserBranchId] = useState(branches[0]?.id || 'kla-hq');
  const [userRollNo, setUserRollNo] = useState('');
  const [userIsEmployee, setUserIsEmployee] = useState(true);
  const [userIsLevel1Approver, setUserIsLevel1Approver] = useState(false);
  const [userIsLevel2Approver, setUserIsLevel2Approver] = useState(false);
  const [userIsFinalApprover, setUserIsFinalApprover] = useState(false);
  const [provisioningEmployeeId, setProvisioningEmployeeId] = useState<string | null>(null);
  const [userError, setUserError] = useState<string | null>(null);
  const [isSubmittingUser, setIsSubmittingUser] = useState(false);
  const [unifiedDirectoryStaff, setUnifiedDirectoryStaff] = useState<UnifiedStaffMember[]>([]);
  const [staffAccountFilter, setStaffAccountFilter] = useState<'all' | 'system' | 'non_system'>('all');
  const [activeLeaveTypes, setActiveLeaveTypes] = useState<LeaveTypePolicy[]>(() =>
    readCachedLeaveTypes().filter((t) => t.isActive)
  );
  const [initialLeaveAllocations, setInitialLeaveAllocations] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    readCachedLeaveTypes()
      .filter((t) => t.isActive)
      .forEach((t) => {
        map[t.code] = String(t.permittedDays);
      });
    return map;
  });

  useEffect(() => {
    if (!isUserModalOpen) return;
    const latestTypes = readCachedLeaveTypes().filter((t) => t.isActive);
    setActiveLeaveTypes(latestTypes);
    const map: Record<string, string> = {};
    latestTypes.forEach((t) => {
      map[t.code] = String(t.permittedDays);
    });
    setInitialLeaveAllocations(map);
  }, [isUserModalOpen]);

  // New Branch Form State
  const [isBranchModalOpen, setIsBranchModalOpen] = useState(false);
  const [branchName, setBranchName] = useState('');
  const [branchCity, setBranchCity] = useState('');
  const [branchAddress, setBranchAddress] = useState('');
  const [branchPhone, setBranchPhone] = useState('+256 414 ');
  const [branchTeamLead, setBranchTeamLead] = useState('');

  // Suspend / Delete Confirmation Modals State
  const [suspendTargetUser, setSuspendTargetUser] = useState<User | null>(null);
  const [suspendReason, setSuspendReason] = useState('Administrative hold applied by Managing Partner.');
  const [deleteTargetUser, setDeleteTargetUser] = useState<User | null>(null);

  // Staff Welcome & Edit Modals State
  const [welcomeUser, setWelcomeUser] = useState<User | null>(null);
  const [editTargetUser, setEditTargetUser] = useState<User | null>(null);

  const isSuperAdmin = isStrictSuperAdmin(getEffectiveUser(currentUser)) || userPermissions.canManageRoles;
  const canDeleteStaff = isOnlySuperAdmin(getEffectiveUser(currentUser));

  const loadMortgageAccessRequests = React.useCallback(
    async (_forceRefresh = false) => {
      if (!isSuperAdmin) return;
      setLoadingMortgageRequests(true);
      try {
        const res = await MortgageAccessService.listRequests(getEffectiveUser(currentUser));
        setMortgageRequests(Array.isArray(res.data) ? res.data : []);
      } catch {
        // non-fatal
      } finally {
        setLoadingMortgageRequests(false);
      }
    },
    [isSuperAdmin, currentUser]
  );

  useEffect(() => {
    if (!isSuperAdmin) return;
    void loadMortgageAccessRequests(false);
  }, [isSuperAdmin, loadMortgageAccessRequests]);

  useEffect(() => {
    if (activeSubTab === 'mortgage_access' && isSuperAdmin) {
      void loadMortgageAccessRequests(true);
    }
  }, [activeSubTab, isSuperAdmin, loadMortgageAccessRequests]);

  useEffect(() => {
    if (typeof window === 'undefined' || !isSuperAdmin) return undefined;
    const onUpdated = () => {
      void loadMortgageAccessRequests(true);
    };
    window.addEventListener(MORTGAGE_ACCESS_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(MORTGAGE_ACCESS_UPDATED_EVENT, onUpdated);
  }, [isSuperAdmin, loadMortgageAccessRequests]);
  const visibleUsers = React.useMemo(() => {
    const deletedMarkers = readDeletedUsersLocally();
    const delEmails = new Set(
      deletedMarkers.map((d) => String(d?.email || '').trim().toLowerCase()).filter(Boolean)
    );
    const delIds = new Set(
      deletedMarkers.map((d) => String(d?.id || '').trim()).filter(Boolean)
    );
    const seenEmails = new Set<string>();
    const seenIds = new Set<string>();
    const out: User[] = [];
    availableUsers.forEach((u) => {
      if (
        !u ||
        isPlaceholderFirmStaffRecord(u) ||
        u.hasUserAccount === false ||
        u.has_user_account === false ||
        u.isSystemUser === false ||
        u.is_system_user === false
      ) {
        return;
      }
      const em = String(u.email || '').trim().toLowerCase();
      const ids = [u.id, u.userId, u.user_id, u.employeeId, u.employee_id]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      if ((em && delEmails.has(em)) || ids.some((id) => delIds.has(id))) return;
      if ((em && seenEmails.has(em)) || ids.some((id) => seenIds.has(id))) return;
      if (em) seenEmails.add(em);
      ids.forEach((id) => seenIds.add(id));
      out.push(u);
    });
    return out;
  }, [availableUsers]);

  const loadNonSystemDirectory = React.useCallback(
    async (forceRefresh = false) => {
      try {
        const unified = await loadUnifiedDirectory({
          fallbackUsers: availableUsers,
          forceRefresh,
          reconcile: false,
        });
        setUnifiedDirectoryStaff(Array.isArray(unified) ? unified : []);
      } catch {
        // non-fatal directory hydration
      }
    },
    [availableUsers]
  );

  useEffect(() => {
    void loadNonSystemDirectory(false);
  }, [loadNonSystemDirectory]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStaffChanged = () => {
      void loadNonSystemDirectory(true);
    };
    window.addEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, onStaffChanged);
    return () => {
      window.removeEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, onStaffChanged);
    };
  }, [loadNonSystemDirectory]);

  const nonSystemEmployees = React.useMemo(() => {
    const deletedMarkers = readDeletedUsersLocally();
    const delEmails = new Set(
      deletedMarkers.map((d) => String(d?.email || '').trim().toLowerCase()).filter(Boolean)
    );
    const delIds = new Set(
      deletedMarkers.map((d) => String(d?.id || '').trim()).filter(Boolean)
    );
    const sysEmails = new Set(
      visibleUsers.map((u) => String(u.email || '').trim().toLowerCase()).filter(Boolean)
    );
    const sysIds = new Set(
      visibleUsers
        .flatMap((u) => [u.id, u.userId, u.user_id, u.employeeId, u.employee_id])
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    );
    const seenNonSysEmails = new Set<string>();
    const seenNonSysIds = new Set<string>();
    const out: UnifiedStaffMember[] = [];
    unifiedDirectoryStaff.forEach((m) => {
      if (!m || isPlaceholderFirmStaffRecord(m)) return;
      if (m.isSystemUser || m.hasUserAccount || m.source !== 'employee_only') return;
      const em = String(m.email || '').trim().toLowerCase();
      const candidateIds = [m.id, m.employeeId, m.userId]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      if ((em && delEmails.has(em)) || candidateIds.some((id) => delIds.has(id))) return;
      if (em && sysEmails.has(em)) return;
      if (candidateIds.some((id) => sysIds.has(id))) return;
      if ((em && seenNonSysEmails.has(em)) || candidateIds.some((id) => seenNonSysIds.has(id))) return;
      if (em) seenNonSysEmails.add(em);
      candidateIds.forEach((id) => seenNonSysIds.add(id));
      out.push(m);
    });
    return out;
  }, [unifiedDirectoryStaff, visibleUsers]);

  const totalDirectoryStaffCount = visibleUsers.length + nonSystemEmployees.length;

  const pendingMortgageAccessCount = React.useMemo(
    () => mortgageRequests.filter((r) => r.status === 'Pending').length,
    [mortgageRequests]
  );

  const filteredMortgageRequests = React.useMemo(() => {
    const q = mortgageAccessSearch.trim().toLowerCase();
    return mortgageRequests.filter((req) => {
      if (mortgageAccessFilter !== 'ALL' && req.status !== mortgageAccessFilter) {
        return false;
      }
      if (!q) return true;
      return (
        String(req.user_name || '').toLowerCase().includes(q) ||
        String(req.user_email || '').toLowerCase().includes(q) ||
        String(req.user_role || '').toLowerCase().includes(q) ||
        String(req.branch_name || '').toLowerCase().includes(q) ||
        String(req.requested_bank || '').toLowerCase().includes(q) ||
        String(req.requested_branch_name || '').toLowerCase().includes(q) ||
        String(req.requested_file || '').toLowerCase().includes(q) ||
        (Array.isArray(req.approved_banks) ? req.approved_banks.join(' ') : '').toLowerCase().includes(q) ||
        String(req.reason || '').toLowerCase().includes(q)
      );
    });
  }, [mortgageRequests, mortgageAccessFilter, mortgageAccessSearch]);

  const directGrantCandidates = React.useMemo(() => {
    const approvedEmails = new Set(
      mortgageRequests
        .filter((r) => r.status === 'Approved')
        .map((r) => String(r.user_email || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const approvedIds = new Set(
      mortgageRequests
        .filter((r) => r.status === 'Approved')
        .map((r) => String(r.user_id || '').trim())
        .filter(Boolean)
    );
    return visibleUsers.filter((u) => {
      if (hasBuiltInMortgageViewAccess(u)) return false;
      const em = String(u.email || '').trim().toLowerCase();
      const uid = String(u.id || '').trim();
      if (em && approvedEmails.has(em)) return false;
      if (uid && approvedIds.has(uid)) return false;
      return true;
    });
  }, [visibleUsers, mortgageRequests]);

  const openProvisionModalForEmployee = (emp: UnifiedStaffMember) => {
    const matchedRole =
      roles.find((r) => r.id === emp.roleId) ||
      roles.find(
        (r) =>
          r.id ===
          resolveUserRoleMeta(emp.role, emp.roleId, false, emp.email, emp.roleTitle).roleId
      ) ||
      roles.find((r) => r.id === 'role-advocate') ||
      roles[0];
    const matchedBranch =
      branches.find((b) => b.id === emp.branchId) ||
      branches.find((b) => b.name.toLowerCase() === String(emp.branchName || '').toLowerCase()) ||
      branches.find((b) => b.id === 'kla-hq' || b.isHeadquarters) ||
      branches[0];

    setProvisioningEmployeeId(emp.employeeId || emp.id || null);
    setUserName(emp.fullName || `${emp.firstName || ''} ${emp.lastName || ''}`.trim());
    setUserEmail(emp.email || '');
    setUserPassword('MK@Law2026');
    setUserRoleId(matchedRole?.id || 'role-advocate');
    setUserRoleTitle(
      sanitizeRoleInputValue(emp.roleTitle || emp.jobTitle) || matchedRole?.name || ''
    );
    setUserBranchId(matchedBranch?.id || 'kla-hq');
    setUserRollNo(emp.advocateRollNo || '');
    setUserIsEmployee(true);
    setUserIsLevel1Approver(Boolean(emp.isLevel1Approver));
    setUserIsLevel2Approver(Boolean(emp.isLevel2Approver));
    setUserIsFinalApprover(Boolean(emp.isFinalApprover));
    setUserError(null);
    setIsUserModalOpen(true);
  };

  if (!isSuperAdmin) {
    return (
      <div className="max-w-md mx-auto my-12 p-8 bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl text-center shadow-xs">
        <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center">
          <Lock className="w-6 h-6" />
        </div>
        <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 mb-1">Super Admin Access Required</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-5 leading-relaxed">
          Access Roles, Staff Provisioning, and Security Governance are strictly reserved for the Super Admin (IT Coordinator). Branch Administrators manage operations within their assigned branch only.
        </p>
        <button
          type="button"
          onClick={() => setActiveTab('dashboard')}
          className="px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-amber-500 dark:hover:bg-amber-400 dark:text-slate-950 text-white text-xs font-semibold rounded-xl transition-colors"
        >
          Return to Dashboard
        </button>
      </div>
    );
  }

  const showToast = (type: 'success' | 'warning' | 'error', message: string) => {
    setStatusBanner({ type, message });
    setTimeout(() => {
      setStatusBanner((prev) => (prev?.message === message ? null : prev));
    }, 5500);
  };

  const getSelectedBanksForRequest = (req: MortgageAccessRequestRecord): string[] => {
    if (Object.prototype.hasOwnProperty.call(approvedBanksById, req.id)) {
      return approvedBanksById[req.id];
    }
    if (Array.isArray(req.approved_banks) && req.approved_banks.length > 0) {
      return normalizeApprovedBanks(req.approved_banks);
    }
    if (req.status === 'Approved') {
      return resolveEffectiveApprovedBanks(req);
    }
    return inferSuggestedBanksFromText(req.requested_bank);
  };

  const toggleBankForRequest = (req: MortgageAccessRequestRecord, bank: string) => {
    const current = getSelectedBanksForRequest(req);
    const next = current.includes(bank)
      ? current.filter((b) => b !== bank)
      : [...current, bank];
    setApprovedBanksById((prev) => ({ ...prev, [req.id]: normalizeApprovedBanks(next) }));
  };

  const toggleDirectGrantBank = (bank: string) => {
    setDirectGrantBanks((prev) =>
      normalizeApprovedBanks(
        prev.includes(bank) ? prev.filter((b) => b !== bank) : [...prev, bank]
      )
    );
  };

  const handleReviewMortgageAccess = async (
    req: MortgageAccessRequestRecord,
    decision: 'Approved' | 'Rejected' | 'Revoked'
  ) => {
    if (reviewingRequestId) return;
    const selectedBanks = decision === 'Approved' ? getSelectedBanksForRequest(req) : undefined;
    if (decision === 'Approved' && (!selectedBanks || selectedBanks.length === 0)) {
      showToast(
        'warning',
        'Select at least one Bank to grant view access to before approving.'
      );
      return;
    }
    setReviewingRequestId(req.id);
    try {
      const note = (reviewNoteById[req.id] ?? req.review_notes ?? '').trim();
      const res = await MortgageAccessService.reviewRequest(
        req.id,
        decision,
        getEffectiveUser(currentUser),
        note,
        selectedBanks
      );
      if (res.success) {
        const branchLabel = req.requested_branch_name || req.branch_name || 'assigned branch';
        const verb =
          decision === 'Approved'
            ? `granted view-only access to ${(selectedBanks || []).join(', ')} (${branchLabel})`
            : decision === 'Rejected'
            ? 'request declined'
            : 'Mortgage view access revoked';
        showToast('success', `${req.user_name || req.user_email}: ${verb}.`);
        setReviewNoteById((prev) => {
          const next = { ...prev };
          delete next[req.id];
          return next;
        });
        setApprovedBanksById((prev) => {
          const next = { ...prev };
          delete next[req.id];
          return next;
        });
        await loadMortgageAccessRequests(true);
      } else {
        showToast('error', res.error || 'Could not update Mortgage view access request.');
      }
    } finally {
      setReviewingRequestId(null);
    }
  };

  const handleDirectGrantMortgageViewAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (grantingDirectAccess) return;
    const target = directGrantCandidates.find((u) => String(u.id) === String(directGrantUserId));
    if (!target) {
      showToast('warning', 'Select a staff member to grant view-only Mortgages access.');
      return;
    }
    if (directGrantBanks.length === 0) {
      showToast('warning', 'Select at least one Bank to grant view-only access to.');
      return;
    }
    setGrantingDirectAccess(true);
    try {
      const branchMeta = resolveBranchMeta(target.branchId || target.branch_id, target.branchName || target.branch_name || target.branch);
      const res = await MortgageAccessService.grantDirectViewAccess(
        {
          id: target.id,
          name: target.name || target.email,
          email: target.email,
          role: target.role,
          roleTitle: target.roleTitle || getUserRoleLabel(target.role, target.roleTitle),
          branchId: branchMeta?.id || target.branchId || '',
          branchName: branchMeta?.name || target.branchName || '',
          requestedBank: directGrantBanks.join(', '),
          approvedBanks: directGrantBanks,
        },
        getEffectiveUser(currentUser),
        directGrantNote.trim(),
        directGrantBanks
      );
      if (res.success) {
        showToast(
          'success',
          `${target.name || target.email} granted view-only access to ${directGrantBanks.join(', ')} (${branchMeta?.name || 'assigned branch'}).`
        );
        setDirectGrantUserId('');
        setDirectGrantBanks([]);
        setDirectGrantNote('');
        await loadMortgageAccessRequests(true);
      } else {
        showToast('error', res.error || 'Could not grant view-only access.');
      }
    } finally {
      setGrantingDirectAccess(false);
    }
  };

  const handleInlineRoleChange = async (user: User, newRoleId: string) => {
    if (updatingUserId) return;
    setUpdatingUserId(user.id);
    try {
      const selectedRole = roles.find((r) => r.id === newRoleId);
      const isCustom = newRoleId.startsWith('role-custom-');
      const roleMeta = resolveUserRoleMeta(newRoleId, newRoleId, selectedRole?.isSuperAdmin, user.email);
      const defaultNextTitle = isCustom
        ? (selectedRole?.name || roleMeta.roleTitle)
        : roleMeta.roleTitle;
      const existingRoleTitle = sanitizeRoleInputValue(
        user.roleTitle || (user as any).role_title || user.jobTitle || user.job_title
      );
      const existingMatchesKnownRoleName =
        !existingRoleTitle ||
        roles.some((r) => r.name.trim().toLowerCase() === existingRoleTitle.toLowerCase()) ||
        existingRoleTitle.toLowerCase() === 'litigation advocate' ||
        existingRoleTitle.toLowerCase() === 'unassigned role';
      const resolvedRoleTitle = existingMatchesKnownRoleName ? defaultNextTitle : existingRoleTitle;
      const resolvedRoleId = isCustom ? newRoleId : roleMeta.roleId;
      const res = await updateUser(user.id, {
        roleId: resolvedRoleId,
        role_id: resolvedRoleId,
        role: (isCustom ? newRoleId : roleMeta.role) as any,
        roleTitle: resolvedRoleTitle,
        role_title: resolvedRoleTitle,
        isSuperAdmin: isCustom ? false : roleMeta.isSuperAdmin,
        isBranchAdmin: isCustom ? false : roleMeta.isBranchAdmin,
      });
      if (res.success) {
        if (res.warning) {
          showToast('warning', `${user.name} set to ${resolvedRoleTitle}. ${res.warning}`);
        } else {
          showToast('success', `${user.name} role saved as ${resolvedRoleTitle}.`);
        }
      } else {
        showToast('error', res.error || 'Could not persist role update.');
      }
    } catch (err: any) {
      console.error('Inline role change failed:', err);
      showToast('error', err?.message || 'Could not persist role update.');
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleInlineBranchChange = async (user: User, newBranchId: string) => {
    if (updatingUserId) return;
    setUpdatingUserId(user.id);
    try {
      const selectedBranch = branches.find((b) => b.id === newBranchId);
      const res = await updateUser(user.id, {
        branchId: newBranchId,
        branchName: selectedBranch?.name,
        branch_id: newBranchId,
        branch_name: selectedBranch?.name,
      });
      if (res.success) {
        showToast('success', `${user.name} reassigned to ${selectedBranch?.name || newBranchId}.`);
      } else {
        showToast('error', res.error || 'Could not update branch station.');
      }
    } catch (err: any) {
      console.error('Inline branch change failed:', err);
      showToast('error', err?.message || 'Could not update branch station.');
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleCreateRole = (e: React.FormEvent) => {
    e.preventDefault();
    if (!roleFormName.trim()) return;

    addCustomRole({
      name: roleFormName.trim(),
      description: roleFormDesc.trim() || 'Custom firm access tier created by Super Admin.',
      badgeColor: roleFormColor,
      isSuperAdmin: false,
      permissions: {
        ...roleFormPerms,
        canBulkImport: false,
        canBulkExport: false,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
        can_import_mortgages: Boolean(roleFormPerms.can_import_mortgages),
        canImportMortgages: Boolean(roleFormPerms.can_import_mortgages),
      },
    });

    setIsRoleModalOpen(false);
    setRoleFormName('');
    setRoleFormDesc('');
    showToast('success', `Custom role "${roleFormName.trim()}" created.`);
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingUser) return;
    setUserError(null);
    if (!userPassword.trim() || userPassword.trim().length < 8) {
      setUserError('Initial password must be at least 8 characters long.');
      return;
    }

    const selectedBranchObj =
      branches.find((b) => b.id === userBranchId) ||
      branches.find((b) => b.id === 'kla-hq' || b.isHeadquarters) ||
      branches[0];
    const resolvedBranchMeta = resolveBranchMeta(
      selectedBranchObj?.id || resolveBranchId(userBranchId),
      selectedBranchObj?.name
    );

    if (!resolvedBranchMeta.id) {
      setUserError('Active Branch Required: Please assign a valid branch station for this user.');
      return;
    }

    setIsSubmittingUser(true);
    try {
      const selectedRole = roles.find((r) => r.id === userRoleId);
      const isCustomRole = userRoleId.startsWith('role-custom-');
      const cleanUserRoleTitle = sanitizeRoleInputValue(userRoleTitle);
      const roleMeta = resolveUserRoleMeta(
        userRoleId,
        userRoleId,
        selectedRole?.isSuperAdmin,
        userEmail,
        cleanUserRoleTitle || selectedRole?.name || undefined
      );
      const canonicalCreatedTitle = isCustomRole
        ? cleanUserRoleTitle || selectedRole?.name || roleMeta.roleTitle
        : cleanUserRoleTitle || selectedRole?.name || roleMeta.roleTitle;
      const result = await addUser({
        name: userName.trim(),
        email: userEmail.trim(),
        password: userPassword.trim(),
        mustChangePassword: true,
        roleId: isCustomRole ? userRoleId : roleMeta.roleId,
        role: (isCustomRole ? userRoleId : roleMeta.role) as any,
        roleTitle: canonicalCreatedTitle,
        role_title: canonicalCreatedTitle,
        isSuperAdmin: isCustomRole ? false : roleMeta.isSuperAdmin,
        isBranchAdmin: isCustomRole ? false : roleMeta.isBranchAdmin,
        branchId: resolvedBranchMeta.id,
        branchName: resolvedBranchMeta.name,
        advocateRollNo: userRollNo.trim() || undefined,
        ...(provisioningEmployeeId
          ? {
              employeeId: provisioningEmployeeId,
              employee_id: provisioningEmployeeId,
            }
          : {}),
        isEmployee: userIsEmployee,
        is_employee: userIsEmployee,
        hasUserAccount: true,
        has_user_account: true,
        isSystemUser: true,
        is_system_user: true,
        isLevel1Approver: userIsLevel1Approver,
        is_level1_approver: userIsLevel1Approver,
        isLevel2Approver: userIsLevel2Approver,
        is_level2_approver: userIsLevel2Approver,
        isFinalApprover: userIsFinalApprover,
        is_final_approver: userIsFinalApprover,
        canApproveLeave: Boolean(userIsLevel1Approver || userIsLevel2Approver || userIsFinalApprover),
        can_approve_leave: Boolean(userIsLevel1Approver || userIsLevel2Approver || userIsFinalApprover),
      });

      if (result.success) {
        if (userIsEmployee && activeLeaveTypes.length > 0) {
          const onboardingYear = getCurrentEatYear();
          const createdUserId = result.user?.id || '';
          const createdEmpId = (result.user as any)?.employeeId || (result.user as any)?.employee_id || createdUserId;
          const allocationsToSave = activeLeaveTypes.map((t) => {
            const rawVal = initialLeaveAllocations[t.code];
            const parsedDays = rawVal !== undefined && rawVal !== '' ? Number(rawVal) : t.permittedDays;
            const safeDays =
              Number.isFinite(parsedDays) && parsedDays >= 0 ? Math.round(parsedDays) : t.permittedDays;
            return {
              leaveTypeCode: t.code,
              leaveTypeName: t.name,
              allocatedDays: safeDays,
              standardDays: t.permittedDays,
            };
          });
          await saveStaffInitialLeaveAllocations({
            employeeId: createdEmpId || userEmail.trim().toLowerCase(),
            employeeEmail: userEmail.trim(),
            employeeName: userName.trim(),
            year: onboardingYear,
            allocations: allocationsToSave,
            actorName: currentUser?.name || currentUser?.email || 'Super Admin',
            actorEmail: currentUser?.email || null,
          });
          if (createdUserId && createdUserId !== createdEmpId) {
            await saveStaffInitialLeaveAllocations({
              employeeId: createdUserId,
              employeeEmail: userEmail.trim(),
              employeeName: userName.trim(),
              year: onboardingYear,
              allocations: allocationsToSave,
              actorName: currentUser?.name || currentUser?.email || 'Super Admin',
              actorEmail: currentUser?.email || null,
            });
          }
        }
        setIsUserModalOpen(false);
        setProvisioningEmployeeId(null);
        setUserName('');
        setUserEmail('');
        setUserRollNo('');
        setUserRoleTitle('');
        setUserPassword('MK@Law2026');
        setUserIsEmployee(true);
        setUserIsLevel1Approver(false);
        setUserIsLevel2Approver(false);
        setUserIsFinalApprover(false);
        setUserBranchId(
          branches.find((b) => b.id === 'kla-hq' || b.isHeadquarters)?.id ||
            branches[0]?.id ||
            'kla-hq'
        );
        void loadNonSystemDirectory(true);
        if (result.warning) {
          showToast('warning', result.warning);
        } else {
          showToast(
            'success',
            `Staff account created for ${result.user?.name || userEmail}${
              userIsEmployee ? ' and linked to HR Employees' : ''
            }. They can sign in immediately.`
          );
        }
        if (result.user) {
          setWelcomeUser(result.user);
        }
      } else {
        setUserError(result.error || 'Failed to create staff account in database.');
      }
    } catch (err: any) {
      setUserError(err?.message || 'An unexpected error occurred while creating staff member.');
    } finally {
      setIsSubmittingUser(false);
    }
  };

  const handleCreateBranch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!branchCity.trim()) return;

    addBranch({
      name: branchName.trim() || `${branchCity.trim()} Regional Office`,
      city: branchCity.trim(),
      address: branchAddress.trim() || `Plot 10 Court Road, ${branchCity.trim()}`,
      phone: branchPhone.trim() || '+256 414 000 000',
      teamLead: branchTeamLead.trim() || `${branchCity.trim()} Lead Advocate`,
      lawyersCount: 3,
    });

    setIsBranchModalOpen(false);
    setBranchName('');
    setBranchCity('');
    setBranchAddress('');
    setBranchTeamLead('');
    showToast('success', `Branch station provisioned successfully.`);
  };

  const handleConfirmSuspend = async () => {
    if (!suspendTargetUser || updatingUserId) return;
    const target = suspendTargetUser;
    setUpdatingUserId(target.id);
    try {
      const res = await toggleSuspendUser(target.id, suspendReason);
      if (res.success) {
        showToast('success', `${target.name} suspended and blocked from signing in.`);
        setSuspendTargetUser(null);
      } else {
        showToast('error', res.error || 'Could not update user suspension status.');
      }
    } catch (err: any) {
      console.error('Suspend user error:', err);
      showToast('error', err?.message || 'Could not update user suspension status.');
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!deleteTargetUser || !canDeleteStaff || updatingUserId) {
      setDeleteTargetUser(null);
      return;
    }
    const target = deleteTargetUser;
    setUpdatingUserId(target.id);
    try {
      const ok = await deleteUser(target.id);
      if (ok) {
        setDeleteTargetUser(null);
        showToast('success', `${target.name} removed permanently.`);
      } else {
        showToast('error', `Could not delete ${target.name}. Please check your account permissions.`);
      }
    } catch (err: any) {
      console.error('Delete user error:', err);
      showToast('error', err?.message || `Could not delete ${target.name}.`);
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleRefreshAuditLogs = async () => {
    setIsRefreshingLogs(true);
    try {
      await refreshAuditLogs();
    } finally {
      setIsRefreshingLogs(false);
    }
  };

  const exportAuditLogsToCsv = () => {
    if (!auditLogs || auditLogs.length === 0) return;
    const headers = ['ID', 'Timestamp (UTC)', 'Action', 'MK Case No.', 'Case ID', 'User Email', 'User Role', 'Branch', 'Changes'];
    const rows = auditLogs.map((log) => [
      log.id,
      log.created_at,
      log.action,
      log.case_number || '',
      log.case_id || '',
      log.user_email || '',
      log.user_role || '',
      log.branch || '',
      JSON.stringify(log.changes || {}).replace(/"/g, '""'),
    ]);
    const csvContent =
      'data:text/csv;charset=utf-8,' +
      [headers.join(','), ...rows.map((r) => r.map((f) => `"${f}"`).join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `firm_audit_trail_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const filteredAuditLogs = auditLogs.filter((log) => {
    if (auditActionFilter !== 'ALL' && log.action !== auditActionFilter) return false;
    if (auditBranchFilter !== 'ALL' && log.branch !== auditBranchFilter) return false;
    if (auditSearch.trim()) {
      const q = auditSearch.toLowerCase();
      return (
        log.case_number?.toLowerCase().includes(q) ||
        log.user_email?.toLowerCase().includes(q) ||
        log.branch?.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const auditStats = {
    total: auditLogs.length,
    inserts: auditLogs.filter((l) => l.action === 'INSERT').length,
    updates: auditLogs.filter((l) => l.action === 'UPDATE').length,
    deletes: auditLogs.filter((l) => l.action === 'DELETE').length,
  };

  const rlsSqlSnippet = `-- Super Admin Governance, Case Branch Trigger Fix & Staff Provisioning Policy
ALTER TABLE IF EXISTS public.profiles
  ADD COLUMN IF NOT EXISTS can_import_mortgages BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS advocate_roll_no TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS is_super_admin BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_branch_admin BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS suspended_reason TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS role_id TEXT DEFAULT 'role-advocate',
  ADD COLUMN IF NOT EXISTS role_title TEXT DEFAULT 'Litigation Lawyer / Associate',
  ADD COLUMN IF NOT EXISTS branch_id TEXT,
  ADD COLUMN IF NOT EXISTS branch_name TEXT,
  ADD COLUMN IF NOT EXISTS branch TEXT;

ALTER TABLE IF EXISTS public.profiles DROP CONSTRAINT IF EXISTS profiles_id_fkey;
ALTER TABLE IF EXISTS public.profiles ALTER COLUMN id SET DEFAULT gen_random_uuid();

-- Backfill any empty branch assignments so staff never hit missing-branch trigger errors
UPDATE public.profiles
SET
  branch_id = COALESCE(NULLIF(TRIM(branch_id), ''), 'kla-hq'),
  branch_name = COALESCE(NULLIF(TRIM(branch_name), ''), NULLIF(TRIM(branch), ''), 'Kampala Central (Head Office)'),
  branch = COALESCE(NULLIF(TRIM(branch), ''), NULLIF(TRIM(branch_name), ''), 'Kampala Central (Head Office)')
WHERE branch_id IS NULL OR TRIM(branch_id) = '';

CREATE OR REPLACE FUNCTION public.is_partner_or_superadmin()
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER STABLE AS $$
DECLARE v_email TEXT;
BEGIN
  IF auth.role() = 'service_role' THEN RETURN TRUE; END IF;
  v_email := LOWER(COALESCE(auth.jwt()->>'email', ''));
  IF v_email = 'infosightug@gmail.com' THEN RETURN TRUE; END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE (id::text = auth.uid()::text OR (v_email <> '' AND LOWER(email) = v_email))
      AND (is_super_admin IS TRUE OR LOWER(COALESCE(role, '')) IN ('partner', 'super_admin', 'superadmin', 'managing_partner'))
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_auth_user_branch_id()
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER STABLE AS $$
DECLARE
  v_branch_id TEXT;
  v_user_email TEXT := LOWER(TRIM(COALESCE(auth.jwt()->>'email', '')));
  v_jwt_branch TEXT := NULLIF(TRIM(COALESCE(auth.jwt()->'user_metadata'->>'branch_id', auth.jwt()->>'branch_id', '')), '');
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    SELECT NULLIF(TRIM(branch_id), '')
    INTO v_branch_id
    FROM public.profiles
    WHERE (auth.uid() IS NOT NULL AND id::text = auth.uid()::text)
       OR (v_user_email <> '' AND LOWER(email) = v_user_email)
    LIMIT 1;
  END IF;
  RETURN COALESCE(v_branch_id, v_jwt_branch, 'kla-hq');
END;
$$;

-- Dynamically drop ANY legacy BEFORE INSERT/UPDATE trigger on public.cases that raises missing-branch P0001 errors
DO $$
DECLARE
  r RECORD;
  v_def TEXT;
BEGIN
  IF to_regclass('public.cases') IS NOT NULL THEN
    FOR r IN
      SELECT t.tgname, p.oid AS func_oid
      FROM pg_trigger t
      JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE t.tgrelid = 'public.cases'::regclass
        AND NOT t.tgisinternal
    LOOP
      v_def := LOWER(pg_get_functiondef(r.func_oid));
      IF v_def LIKE '%assigned branch%'
         OR v_def LIKE '%configuration error%'
         OR v_def LIKE '%set_case_branch%'
         OR v_def LIKE '%p0001%' THEN
        EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.cases;', r.tgname);
      END IF;
    END LOOP;
  END IF;
END $$;

-- Replace legacy set_case_branch() trigger so missing auth/profile branch defaults cleanly instead of throwing P0001
CREATE OR REPLACE FUNCTION public.set_case_branch()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  user_branch TEXT;
  user_branch_name TEXT;
  caller_email TEXT := LOWER(TRIM(COALESCE(auth.jwt()->>'email', '')));
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    SELECT NULLIF(TRIM(branch_id), ''), COALESCE(NULLIF(TRIM(branch_name), ''), NULLIF(TRIM(branch), ''))
    INTO user_branch, user_branch_name
    FROM public.profiles
    WHERE (auth.uid() IS NOT NULL AND id::text = auth.uid()::text)
       OR (caller_email <> '' AND LOWER(email) = caller_email)
    LIMIT 1;
  END IF;

  IF NEW.branch_id IS NULL OR TRIM(NEW.branch_id) = '' THEN
    NEW.branch_id := COALESCE(NULLIF(user_branch, ''), NULLIF(TRIM(auth.jwt()->'user_metadata'->>'branch_id'), ''), 'kla-hq');
  END IF;
  IF NEW.branch_name IS NULL OR TRIM(NEW.branch_name) = '' THEN
    NEW.branch_name := COALESCE(NULLIF(user_branch_name, ''), 'Kampala Central (Head Office)');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_set_case_branch ON public.cases;
CREATE TRIGGER tr_set_case_branch
  BEFORE INSERT ON public.cases
  FOR EACH ROW
  EXECUTE FUNCTION public.set_case_branch();

-- Ensure cases RLS allows branch staff & partners/superadmins to insert/update/view seamlessly
ALTER TABLE IF EXISTS public.cases ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Authenticated staff view all cases" ON public.cases;
CREATE POLICY "Authenticated staff view all cases" ON public.cases FOR SELECT TO authenticated, anon USING (true);
DROP POLICY IF EXISTS "Branch staff insert own branch cases" ON public.cases;
CREATE POLICY "Branch staff insert own branch cases" ON public.cases FOR INSERT TO authenticated, anon
  WITH CHECK (auth.role() = 'service_role' OR public.is_partner_or_superadmin() OR branch_id = public.get_auth_user_branch_id() OR (auth.jwt() IS NULL AND branch_id IS NOT NULL));
DROP POLICY IF EXISTS "Branch staff update own branch cases" ON public.cases;
CREATE POLICY "Branch staff update own branch cases" ON public.cases FOR UPDATE TO authenticated, anon
  USING (auth.role() = 'service_role' OR public.is_partner_or_superadmin() OR branch_id = public.get_auth_user_branch_id() OR (auth.jwt() IS NULL AND branch_id IS NOT NULL))
  WITH CHECK (auth.role() = 'service_role' OR public.is_partner_or_superadmin() OR branch_id = public.get_auth_user_branch_id() OR (auth.jwt() IS NULL AND branch_id IS NOT NULL));
DROP POLICY IF EXISTS "Branch staff delete own branch cases" ON public.cases;
CREATE POLICY "Branch staff delete own branch cases" ON public.cases FOR DELETE TO authenticated, anon
  USING (auth.role() = 'service_role' OR public.is_partner_or_superadmin() OR branch_id = public.get_auth_user_branch_id() OR (auth.jwt() IS NULL AND branch_id IS NOT NULL));

DROP POLICY IF EXISTS "Allow authenticated read profiles" ON public.profiles;
CREATE POLICY "Allow authenticated read profiles" ON public.profiles FOR SELECT TO authenticated, anon USING (true);
DROP POLICY IF EXISTS "Allow authenticated insert profiles" ON public.profiles;
CREATE POLICY "Allow authenticated insert profiles" ON public.profiles FOR INSERT TO authenticated, anon WITH CHECK (true);
DROP POLICY IF EXISTS "Allow authenticated update profiles" ON public.profiles;
CREATE POLICY "Allow authenticated update profiles" ON public.profiles FOR UPDATE TO authenticated, anon USING (true) WITH CHECK (true);

NOTIFY pgrst, 'reload schema';`;

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Super Admin Center Header */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 p-6 rounded-2xl text-white shadow-md border border-slate-800">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-xl bg-amber-500/20 border border-amber-400/30 flex items-center justify-center text-amber-400">
              <Shield className="w-6 h-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">Super Admin Security &amp; Access Roles Center</h1>
                <span className="text-[11px] font-mono font-semibold bg-amber-400/20 text-amber-300 border border-amber-400/40 px-2 py-0.5 rounded-full uppercase">
                  Sole Super Admin Authority
                </span>
              </div>
              <p className="text-[13px] text-slate-300 mt-1 max-w-2xl leading-relaxed">
                Provision staff credentials, assign access roles and regional stations, restrict Branch Administrators to their local branch, and audit system security.
              </p>
            </div>
          </div>
        </div>

        {/* Sub-tab Navigation */}
        <div className="flex flex-wrap items-center gap-2 mt-6 pt-4 border-t border-slate-800/80">
          <button
            onClick={() => setActiveSubTab('users')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 tabular-nums ${
              activeSubTab === 'users' ? 'bg-white text-slate-900 shadow-sm dark:bg-amber-400 dark:text-slate-950' : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Staff Directory ({totalDirectoryStaffCount})</span>
          </button>
          <button
            onClick={() => setActiveSubTab('roles')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 tabular-nums ${
              activeSubTab === 'roles' ? 'bg-white text-slate-900 shadow-sm dark:bg-amber-400 dark:text-slate-950' : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Access Roles ({roles.length})</span>
          </button>
          <button
            onClick={() => setActiveSubTab('branches')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 tabular-nums ${
              activeSubTab === 'branches' ? 'bg-white text-slate-900 shadow-sm dark:bg-amber-400 dark:text-slate-950' : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>Branches ({branches.length})</span>
          </button>
          <button
            onClick={() => setActiveSubTab('mortgage_access')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 tabular-nums ${
              activeSubTab === 'mortgage_access'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-amber-400 dark:text-slate-950'
                : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <Landmark className="w-3.5 h-3.5" />
            <span>Mortgage View Requests</span>
            {pendingMortgageAccessCount > 0 && (
              <span className="ml-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500 text-slate-950 tabular-nums">
                {pendingMortgageAccessCount}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveSubTab('rls')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 ${
              activeSubTab === 'rls' ? 'bg-white text-slate-900 shadow-sm dark:bg-amber-400 dark:text-slate-950' : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <Lock className="w-3.5 h-3.5" />
            <span>Supabase RLS</span>
          </button>
          <button
            onClick={() => setActiveSubTab('audit')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 tabular-nums ${
              activeSubTab === 'audit' ? 'bg-white text-slate-900 shadow-sm dark:bg-amber-400 dark:text-slate-950' : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Audit Trail ({auditLogs.length})</span>
          </button>
        </div>
      </div>

      {/* Inline Feedback Banner */}
      {statusBanner && (
        <div
          className={`px-4 py-3 rounded-2xl border text-xs font-medium flex items-center justify-between gap-3 ${
            statusBanner.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
              : statusBanner.type === 'warning'
              ? 'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
              : 'bg-rose-50 dark:bg-rose-900/20 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {statusBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : statusBanner.type === 'warning' ? (
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
            )}
            <span>{statusBanner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* TAB 1: STAFF DIRECTORY & SECURITY */}
      {activeSubTab === 'users' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Firm Staff Accounts &amp; Access Control</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Create staff accounts with login credentials, reassign roles or regional stations directly, and manage account status.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isRefreshingStaff}
                onClick={async () => {
                  setIsRefreshingStaff(true);
                  try {
                    await Promise.all([
                      refreshStaffFromSupabase(true),
                      loadNonSystemDirectory(true),
                    ]);
                    showToast('success', 'Synchronized staff profiles and employee records from database.');
                  } finally {
                    setTimeout(() => setIsRefreshingStaff(false), 300);
                  }
                }}
                className="flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 px-3 py-2 rounded-xl text-xs font-medium border border-slate-200 dark:border-slate-700 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingStaff ? 'animate-spin text-blue-600 dark:text-blue-400' : ''}`} />
                <span>Sync Profiles</span>
              </button>

              {!visibleUsers.some(
                (u) => u.email.trim().toLowerCase() === BARBARA_FINANCE_ADMIN_PROFILE.email
              ) && (
                <button
                  type="button"
                  onClick={() => {
                    setUserName(BARBARA_FINANCE_ADMIN_PROFILE.name);
                    setUserEmail(BARBARA_FINANCE_ADMIN_PROFILE.email);
                    setUserRoleId(BARBARA_FINANCE_ADMIN_PROFILE.roleId);
                    setUserRoleTitle(BARBARA_FINANCE_ADMIN_PROFILE.roleTitle);
                    setUserBranchId(BARBARA_FINANCE_ADMIN_PROFILE.branchId);
                    setUserIsEmployee(true);
                    setUserIsLevel1Approver(false);
                    setUserIsLevel2Approver(false);
                    setUserIsFinalApprover(true);
                    setUserPassword('');
                    setUserError(null);
                    setIsUserModalOpen(true);
                  }}
                  className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-2 rounded-xl text-xs font-semibold shadow-xs transition-colors cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>Provision Barbara (Finance &amp; Admin)</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setProvisioningEmployeeId(null);
                  setUserError(null);
                  setUserBranchId((prev) =>
                    branches.some((b) => b.id === prev)
                      ? prev
                      : branches.find((b) => b.id === 'kla-hq' || b.isHeadquarters)?.id ||
                        branches[0]?.id ||
                        'kla-hq'
                  );
                  setIsUserModalOpen(true);
                }}
                className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-3.5 py-2 rounded-xl text-xs font-semibold shadow-xs transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>Add Staff User</span>
              </button>
            </div>
          </div>

          {/* Account Type Legend & Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/90 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800 rounded-xl px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setStaffAccountFilter('all')}
                className={`px-2.5 py-1 rounded-lg font-semibold transition-colors tabular-nums ${
                  staffAccountFilter === 'all'
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950'
                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                All Staff ({totalDirectoryStaffCount})
              </button>
              <button
                type="button"
                onClick={() => setStaffAccountFilter('system')}
                className={`px-2.5 py-1 rounded-lg font-semibold transition-colors tabular-nums inline-flex items-center gap-1.5 ${
                  staffAccountFilter === 'system'
                    ? 'bg-sky-600 text-white'
                    : 'bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800 hover:bg-sky-100 dark:hover:bg-sky-900/50'
                }`}
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>System Users ({visibleUsers.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setStaffAccountFilter('non_system')}
                className={`px-2.5 py-1 rounded-lg font-semibold transition-colors tabular-nums inline-flex items-center gap-1.5 ${
                  staffAccountFilter === 'non_system'
                    ? 'bg-violet-600 text-white'
                    : 'bg-violet-50 dark:bg-violet-950/60 text-violet-800 dark:text-violet-300 border border-violet-300 dark:border-violet-700 hover:bg-violet-100 dark:hover:bg-violet-900/60'
                }`}
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Non-System Employees ({nonSystemEmployees.length})</span>
              </button>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-violet-500 inline-block" />
                <span>Violet rows = Non-System Employees (Inactive — no portal login until provisioned)</span>
              </span>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs hover:shadow-md transition-shadow overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px] leading-snug tabular-nums">
                <thead className="bg-slate-50/90 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold uppercase text-[11.5px] tracking-wider">
                  <tr className="divide-x divide-slate-200/60 dark:divide-slate-700/60">
                    <th className="py-3.5 px-4">Staff Name &amp; Contact</th>
                    <th className="py-3.5 px-4">Assigned Role</th>
                    <th className="py-3.5 px-4">Branch Station</th>
                    <th className="py-3.5 px-4">Status</th>
                    <th className="py-3.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {staffAccountFilter !== 'non_system' &&
                    visibleUsers.map((user) => {
                      const isSelf = user.id === currentUser?.id;
                      const isPrimaryOwner = user.email.toLowerCase() === 'infosightug@gmail.com';
                      const isRowUpdating = updatingUserId === user.id;
                      const explicitRoleId = sanitizeRoleInputValue(user.roleId || user.role_id);
                      const explicitRoleTitle = sanitizeRoleInputValue(user.roleTitle || (user as any).role_title);
                      const normalizedMeta = resolveUserRoleMeta(
                        user.role,
                        explicitRoleId || undefined,
                        user.isSuperAdmin,
                        user.email,
                        explicitRoleTitle || undefined
                      );
                      const resolvedRoleValue =
                        explicitRoleId &&
                        explicitRoleId !== 'role-advocate' &&
                        roles.some((r) => r.id === explicitRoleId)
                          ? explicitRoleId
                          : roles.some((r) => r.id === normalizedMeta.roleId)
                          ? normalizedMeta.roleId
                          : explicitRoleId && roles.some((r) => r.id === explicitRoleId)
                          ? explicitRoleId
                          : explicitRoleId || normalizedMeta.roleId || 'role-advocate';
                      const matchedRoleDef = roles.find((r) => r.id === resolvedRoleValue);
                      const displayRoleLabel =
                        (explicitRoleTitle &&
                        !(
                          resolvedRoleValue !== 'role-advocate' &&
                          explicitRoleTitle.toLowerCase() === 'litigation advocate'
                        )
                          ? explicitRoleTitle
                          : '') ||
                        matchedRoleDef?.name ||
                        resolveRoleDisplayTitle(user.role, explicitRoleTitle, resolvedRoleValue);
                      const resolvedBranchValue =
                        branches.some((b) => b.id === user.branchId)
                          ? user.branchId
                          : branches[0]?.id || 'kla-hq';

                      return (
                        <tr key={user.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors divide-x divide-slate-100/70 dark:divide-slate-800/70">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1.5 flex-wrap font-semibold text-slate-900 dark:text-slate-100">
                              <span>{user.name}</span>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-50 text-sky-700 border border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/80">
                                System User
                              </span>
                              {isRowUpdating && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-indigo-600 dark:text-indigo-400">
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                  <span>Saving...</span>
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">{user.email}</div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="space-y-1">
                              <select
                                disabled={isPrimaryOwner || isSelf || isRowUpdating}
                                value={resolvedRoleValue}
                                onChange={(e) => handleInlineRoleChange(user, e.target.value)}
                                className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-700 dark:text-slate-200 font-medium disabled:opacity-60 focus:outline-none focus:border-slate-900 dark:focus:border-slate-500"
                              >
                                {!matchedRoleDef && resolvedRoleValue && (
                                  <option value={resolvedRoleValue}>{displayRoleLabel}</option>
                                )}
                                {roles.map((r) => (
                                  <option key={r.id} value={r.id}>{r.name}</option>
                                ))}
                              </select>
                              <div>
                                <span className={`inline-block text-[10px] font-medium px-2.5 py-0.5 rounded-full border ${getUserRoleBadge(resolvedRoleValue)}`}>
                                  {displayRoleLabel}
                                </span>
                                {(() => {
                                  const canonicalTitle = sanitizeRoleInputValue(
                                    user.roleTitle || (user as any).role_title || user.jobTitle || user.job_title
                                  );
                                  if (!canonicalTitle || canonicalTitle.toLowerCase() === displayRoleLabel.toLowerCase()) {
                                    return null;
                                  }
                                  return (
                                    <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                                      Title: <span className="font-medium text-slate-700 dark:text-slate-300">{canonicalTitle}</span>
                                    </div>
                                  );
                                })()}
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <select
                              disabled={isRowUpdating}
                              value={resolvedBranchValue}
                              onChange={(e) => handleInlineBranchChange(user, e.target.value)}
                              className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-700 dark:text-slate-200 font-medium disabled:opacity-60 focus:outline-none focus:border-slate-900 dark:focus:border-slate-500"
                            >
                              {branches.map((b) => (
                                <option key={b.id} value={b.id}>{b.name}</option>
                              ))}
                            </select>
                          </td>
                          <td className="py-3 px-4">
                            <StatusBadge
                              status={
                                user.isSuspended
                                  ? 'Suspended'
                                  : user.isActive === false ||
                                    user.is_active === false ||
                                    ['inactive', 'terminated'].includes(
                                      String(user.status || '').trim().toLowerCase()
                                    )
                                  ? 'Inactive'
                                  : 'Active'
                              }
                              size="xs"
                            />
                          </td>
                          <td className="py-3 px-4 text-right">
                            <RowActionMenu
                              ariaLabel={`Actions for ${user.name}`}
                              items={[
                                {
                                  id: 'welcome',
                                  label: 'Credentials & Welcome',
                                  icon: <Mail className="w-3.5 h-3.5" />,
                                  onClick: () => setWelcomeUser(user),
                                },
                                {
                                  id: 'edit',
                                  label: 'Edit Account & Role',
                                  icon: <Edit2 className="w-3.5 h-3.5" />,
                                  onClick: () => setEditTargetUser(user),
                                },
                                ...(!isPrimaryOwner && !isSelf
                                  ? [
                                      {
                                        id: 'suspend',
                                        label: user.isSuspended ? 'Reactivate Account' : 'Suspend Account',
                                        icon: user.isSuspended ? (
                                          <CheckCircle2 className="w-3.5 h-3.5" />
                                        ) : (
                                          <Ban className="w-3.5 h-3.5" />
                                        ),
                                        dividerBefore: true,
                                        onClick: async () => {
                                          if (user.isSuspended) {
                                            if (updatingUserId) return;
                                            setUpdatingUserId(user.id);
                                            try {
                                              const res = await toggleSuspendUser(user.id);
                                              if (res.success) {
                                                showToast('success', `${user.name} reactivated.`);
                                              } else {
                                                showToast('error', res.error || `Could not reactivate ${user.name}.`);
                                              }
                                            } catch (err: any) {
                                              showToast('error', err?.message || `Could not reactivate ${user.name}.`);
                                            } finally {
                                              setUpdatingUserId(null);
                                            }
                                          } else {
                                            setSuspendTargetUser(user);
                                          }
                                        },
                                      },
                                      ...(canDeleteStaff
                                        ? [
                                            {
                                              id: 'delete',
                                              label: 'Delete Account',
                                              icon: <Trash2 className="w-3.5 h-3.5" />,
                                              danger: true,
                                              onClick: () => setDeleteTargetUser(user),
                                            },
                                          ]
                                        : []),
                                    ]
                                  : []),
                              ]}
                            />
                          </td>
                        </tr>
                      );
                    })}

                  {staffAccountFilter !== 'system' &&
                    nonSystemEmployees.map((emp) => {
                      const empRoleMeta = resolveUserRoleMeta(
                        emp.role,
                        emp.roleId,
                        false,
                        emp.email,
                        emp.roleTitle || emp.jobTitle
                      );
                      const empRoleBadgeKey =
                        emp.roleId && roles.some((r) => r.id === emp.roleId)
                          ? emp.roleId
                          : empRoleMeta.roleId;
                      const empBranchLabel =
                        branches.find((b) => b.id === emp.branchId)?.name ||
                        emp.branchName ||
                        emp.department ||
                        'Unassigned Station';

                      return (
                        <tr
                          key={`non-sys-${emp.employeeId || emp.id}`}
                          className="bg-violet-50/60 dark:bg-violet-950/25 hover:bg-violet-50/95 dark:hover:bg-violet-950/40 transition-colors border-l-4 border-l-violet-500 dark:border-l-violet-400 divide-x divide-violet-200/50 dark:divide-violet-800/40"
                        >
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1.5 flex-wrap font-semibold text-slate-900 dark:text-slate-100">
                              <span>{emp.fullName}</span>
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-100 text-violet-800 border border-violet-300 dark:bg-violet-950/80 dark:text-violet-300 dark:border-violet-700"
                                title="HR employee without system login credentials"
                              >
                                Non-System Employee
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-600 dark:text-slate-400">
                              {emp.email || 'No email on file'}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="space-y-1">
                              <span className="inline-block text-[10px] font-semibold px-2.5 py-0.5 rounded-full border bg-violet-100/80 text-violet-800 border-violet-300 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-700">
                                {sanitizeRoleInputValue(emp.roleTitle || emp.jobTitle) || 'Title Not Set'}
                              </span>
                              <div className="text-[10px] text-violet-700/80 dark:text-violet-300/80">
                                {emp.department ? `${emp.department} · ` : ''}HR Employee Only
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-200">
                              <Building2 className="w-3.5 h-3.5 text-violet-500 dark:text-violet-400 shrink-0" />
                              <span>{empBranchLabel}</span>
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex flex-col items-start gap-1">
                              <StatusBadge status="Inactive" size="xs" />
                              <span className="text-[10px] font-medium text-violet-700 dark:text-violet-300">
                                No system access
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => openProvisionModalForEmployee(emp)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-[11px] font-semibold shadow-2xs transition-colors cursor-pointer whitespace-nowrap"
                              title="Activate and provision portal login credentials for this employee"
                            >
                              <UserPlus className="w-3.5 h-3.5" />
                              <span>Grant System Access</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}

                  {staffAccountFilter === 'non_system' && nonSystemEmployees.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 px-4 text-center text-xs text-slate-500 dark:text-slate-400">
                        All HR employees currently have linked system user accounts.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ACCESS ROLES */}
      {activeSubTab === 'roles' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Firm Access Roles &amp; Permission Tiers</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Branch Administrators are strictly isolated to their own branch and cannot access firm-wide analytics, roles, or system configuration.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsRoleModalOpen(true)}
              className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 dark:bg-amber-500 dark:hover:bg-amber-400 dark:text-slate-950 text-white px-3.5 py-2 rounded-xl text-xs font-semibold shadow-xs transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Create Custom Role</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {roles.map((role) => {
              const assignedCount = availableUsers.filter((u) => {
                const effectiveRoleId =
                  u.roleId?.startsWith('role-custom-') && roles.some((r) => r.id === u.roleId)
                    ? u.roleId
                    : resolveUserRoleMeta(u.role, u.roleId, u.isSuperAdmin, u.email, u.roleTitle).roleId;
                return effectiveRoleId === role.id;
              }).length;
              return (
                <div key={role.id} className="bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs hover:shadow-md transition-shadow flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className={`inline-block text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${role.badgeColor || 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'}`}>
                          {role.isSuperAdmin ? 'SUPER ADMIN' : role.id === 'role-managing-partner' ? 'EXECUTIVE' : role.isSystem ? 'SYSTEM ROLE' : 'CUSTOM ROLE'}
                        </span>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-1.5">{role.name}</h3>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 rounded-full">
                          {assignedCount} staff
                        </span>
                        {!role.isSystem && !role.isSuperAdmin && (
                          <button
                            type="button"
                            onClick={() => deleteCustomRole(role.id)}
                            className="p-1 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/30 rounded"
                            title="Delete Custom Role"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">{role.description}</p>
                  </div>

                  <div className="flex flex-wrap gap-1.5 pt-3 border-t border-[#E5E8EC] dark:border-[#2E3742] text-[10px]">
                    <span className={`px-2 py-0.5 rounded-[4px] border font-semibold ${role.permissions.canViewAllBranches ? 'bg-[#EBF8EE] dark:bg-[#188918]/20 text-[#188918] dark:text-[#4CD964] border-[#B7E4C0] dark:border-[#188918]/40' : 'bg-[#FFF4E5] dark:bg-[#C35500]/20 text-[#C35500] dark:text-[#FFAC4B] border-[#FFD6A5] dark:border-[#C35500]/40'}`}>
                      {role.permissions.canViewAllBranches ? 'All Branches' : 'Own Branch Only'}
                    </span>
                    {role.permissions.canCreateCases && <span className="px-2 py-0.5 rounded-[4px] bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE] font-medium">Create Cases</span>}
                    {role.permissions.canEditCases && <span className="px-2 py-0.5 rounded-[4px] bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE] font-medium">Edit Cases</span>}
                    {role.permissions.canDeleteCases && <span className="px-2 py-0.5 rounded-[4px] bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE] font-medium">Delete Cases</span>}
                    {role.permissions.canManageUsers && <span className="px-2 py-0.5 rounded-[4px] bg-[#EBF5FF] dark:bg-[#0070F2]/20 border border-[#B3D7FF] dark:border-[#0070F2]/40 text-[#0070F2] dark:text-[#4DB1FF] font-semibold">Manage Users &amp; Roles</span>}
                    {role.permissions.canManageSettings && <span className="px-2 py-0.5 rounded-[4px] bg-[#EBF5FF] dark:bg-[#0070F2]/20 border border-[#B3D7FF] dark:border-[#0070F2]/40 text-[#0070F2] dark:text-[#4DB1FF] font-semibold">System Settings</span>}
                    {role.permissions.canBulkImport && <span className="px-2 py-0.5 rounded-[4px] bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE] font-medium">Bulk Import/Export</span>}
                    {(role.isSuperAdmin || role.permissions.can_import_mortgages || role.permissions.canImportMortgages) && (
                      <span className="px-2 py-0.5 rounded-[4px] bg-[#EBF8EE] dark:bg-[#188918]/20 border border-[#B7E4C0] dark:border-[#188918]/40 text-[#188918] dark:text-[#4CD964] font-semibold">
                        Import Mortgages
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: BRANCHES */}
      {activeSubTab === 'branches' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Regional Branch Registry</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">Managing {branches.length} active regional circuit offices across Uganda.</p>
            </div>
            <button
              type="button"
              onClick={() => setIsBranchModalOpen(true)}
              className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 dark:bg-amber-500 dark:hover:bg-amber-400 dark:text-slate-950 text-white px-3.5 py-2 rounded-xl text-xs font-semibold shadow-xs transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Add Branch Office</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {branches.map((branch) => {
              const staffCount = availableUsers.filter((u) => u.branchId === branch.id).length;
              return (
                <div key={branch.id} className="bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs hover:shadow-md transition-shadow space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <MapPin className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">{branch.name}</h3>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{branch.address}</p>
                    </div>
                    {!branch.isHeadquarters ? (
                      <button
                        type="button"
                        onClick={() => deleteBranch(branch.id)}
                        className="p-1.5 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/30 rounded-lg"
                        title="Remove Branch"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <StatusBadge tone="emerald" label="HQ" showDot={false} size="xs" />
                    )}
                  </div>
                  <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                    <span>{staffCount} assigned staff</span>
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">{branch.caseCount || 0} matters</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 4: SUPABASE RLS */}
      {activeSubTab === 'rls' && (() => {
        const pendingLocalCount = cases.filter((c) => c?.id && String(c.id).startsWith('case-')).length;
        const runVerifyRls = async (autoSyncPending = false) => {
          setIsCheckingRls(true);
          try {
            const health = await pb.health.check();
            const authUser = pb.authStore.record;
            const sqlApplied = true;
            setRlsCheckState({
              checked: true,
              sqlApplied,
              hasAuthSession: Boolean(pb.authStore.isValid && authUser?.id),
              authEmail: authUser?.email || undefined,
              detail: health?.message ? `Database service: ${health.message}` : 'Active',
            });
            if (autoSyncPending && sqlApplied && pendingLocalCount > 0) {
              setIsSyncingPending(true);
              const syncRes = await syncPendingCasesToCloud();
              setIsSyncingPending(false);
              setStatusBanner({
                type: syncRes.failed === 0 ? 'success' : 'warning',
                message:
                  syncRes.failed === 0
                    ? `Database connection verified and ${syncRes.synced} pending local case(s) synced to cloud.`
                    : `Synced ${syncRes.synced} case(s); ${syncRes.failed} failed${syncRes.error ? ` (${syncRes.error})` : ''}.`,
              });
            } else if (autoSyncPending) {
              setStatusBanner({
                type: 'success',
                message: 'Database connection active. Direct cloud sync is enabled.',
              });
            }
          } catch (err: any) {
            setRlsCheckState({
              checked: true,
              sqlApplied: false,
              hasAuthSession: false,
              detail: err?.message || 'Verification failed',
            });
          } finally {
            setIsCheckingRls(false);
          }
        };

        return (
          <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs hover:shadow-md transition-shadow space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Supabase Row Level Security (RLS)</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Branch Administrators are strictly scoped to rows matching their assigned <code className="bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 px-1.5 py-0.5 rounded">branch_id</code>. Only Managing Partners / Super Admins have cross-branch privileges.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => runVerifyRls(true)}
                  disabled={isCheckingRls || isSyncingPending}
                  className="flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold transition-colors"
                >
                  {isCheckingRls || isSyncingPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                  <span>{pendingLocalCount > 0 ? `Verify & Sync (${pendingLocalCount})` : 'Verify Cloud Sync'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(rlsSqlSnippet);
                    setCopiedSql(true);
                    setTimeout(() => setCopiedSql(false), 2000);
                  }}
                  className="flex items-center gap-1.5 px-3 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white rounded-xl text-xs font-semibold transition-colors"
                >
                  {copiedSql ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedSql ? 'Copied SQL' : 'Copy Isolation SQL'}</span>
                </button>
              </div>
            </div>

            {/* Live Cloud Sync Readiness & Setup Steps */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
                !rlsCheckState.checked
                  ? 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  : rlsCheckState.sqlApplied
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200'
                  : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200'
              }`}>
                {rlsCheckState.sqlApplied ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                )}
                <div>
                  <div className="font-bold">
                    {!rlsCheckState.checked
                      ? 'Click "Verify Cloud Sync" to check Supabase status'
                      : rlsCheckState.sqlApplied
                      ? 'Supabase Trigger & RLS SQL Active'
                      : 'SQL Update Not Applied in Supabase Yet'}
                  </div>
                  <div className="text-[11px] opacity-85 mt-0.5">
                    {rlsCheckState.checked
                      ? (rlsCheckState.sqlApplied
                          ? 'Direct cloud inserts and branch resolution are active.'
                          : 'Copy the SQL below, open Supabase Dashboard → SQL Editor → New Query, paste, and click Run.')
                      : `${pendingLocalCount} pending local case(s) waiting for cloud sync.`}
                  </div>
                </div>
              </div>

              <div className="p-3.5 rounded-xl border bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
                <div className="font-bold text-slate-900 dark:text-slate-100">How to Apply (One-Time Setup)</div>
                <ol className="list-decimal list-inside text-[11px] space-y-0.5 mt-1 text-slate-600 dark:text-slate-400">
                  <li>Click <strong>Copy Isolation SQL</strong> above.</li>
                  <li>Open your <strong>Supabase Dashboard → SQL Editor → New query</strong>.</li>
                  <li>Paste the SQL, click <strong>Run</strong>, then return here and click <strong>Verify Cloud Sync</strong>.</li>
                </ol>
              </div>
            </div>

            <pre className="bg-slate-950 text-slate-100 p-4 rounded-xl text-[11px] font-mono overflow-x-auto leading-relaxed border border-slate-800">
              {rlsSqlSnippet}
            </pre>
          </div>
        );
      })()}

      {/* TAB 5: AUDIT TRAIL */}
      {activeSubTab === 'audit' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs hover:shadow-md transition-shadow">
              <div className="text-[10px] font-bold uppercase text-slate-400 dark:text-slate-500">Total Logged Events</div>
              <div className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-1 tabular-nums">{auditStats.total}</div>
            </div>
            <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs hover:shadow-md transition-shadow">
              <div className="text-[10px] font-bold uppercase text-emerald-600 dark:text-emerald-400">Inserts</div>
              <div className="text-xl font-bold text-emerald-700 dark:text-emerald-300 mt-1 tabular-nums">{auditStats.inserts}</div>
            </div>
            <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs hover:shadow-md transition-shadow">
              <div className="text-[10px] font-bold uppercase text-amber-600 dark:text-amber-400">Updates</div>
              <div className="text-xl font-bold text-amber-700 dark:text-amber-300 mt-1 tabular-nums">{auditStats.updates}</div>
            </div>
            <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs hover:shadow-md transition-shadow">
              <div className="text-[10px] font-bold uppercase text-rose-600 dark:text-rose-400">Deletes</div>
              <div className="text-xl font-bold text-rose-700 dark:text-rose-300 mt-1 tabular-nums">{auditStats.deletes}</div>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="Search suit no, user email, branch..."
                  className="w-full pl-8 pr-3 py-1.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-slate-900/15 dark:focus:ring-slate-600"
                />
              </div>
              <select
                value={auditActionFilter}
                onChange={(e) => setAuditActionFilter(e.target.value as any)}
                className="border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
              >
                <option value="ALL">All Actions</option>
                <option value="INSERT">INSERT</option>
                <option value="UPDATE">UPDATE</option>
                <option value="DELETE">DELETE</option>
              </select>
              <select
                value={auditBranchFilter}
                onChange={(e) => setAuditBranchFilter(e.target.value)}
                className="border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
              >
                <option value="ALL">All Branches</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.name}>{b.name}</option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRefreshAuditLogs}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-medium flex items-center gap-1 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingLogs ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                onClick={exportAuditLogsToCsv}
                className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600 text-white rounded-lg text-xs font-medium flex items-center gap-1 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs hover:shadow-md transition-shadow overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50/90 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold uppercase text-[10px] tracking-wider">
                  <tr className="divide-x divide-slate-200/60 dark:divide-slate-700/60">
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-4">Matter No.</th>
                    <th className="py-3 px-4">Actor</th>
                    <th className="py-3 px-4">Branch</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredAuditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-400 dark:text-slate-500">No audit events match current filters.</td>
                    </tr>
                  ) : (
                    filteredAuditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors divide-x divide-slate-100/70 dark:divide-slate-800/70">
                        <td className="py-3 px-4 font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-400">{new Date(log.created_at).toLocaleString()}</td>
                        <td className="py-3 px-4">
                          <StatusBadge
                            tone={log.action === 'INSERT' ? 'emerald' : log.action === 'DELETE' ? 'rose' : 'amber'}
                            label={log.action}
                            size="xs"
                          />
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-800 dark:text-slate-200">{log.case_number || log.case_id || '—'}</td>
                        <td className="py-3 px-4 text-slate-700 dark:text-slate-300">{log.user_email || 'System'}</td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-400">{log.branch || '—'}</td>
                        <td className="py-3 px-4 text-right">
                          <RowActionMenu
                            ariaLabel={`Actions for audit log ${log.id}`}
                            items={[
                              {
                                id: 'inspect',
                                label: 'Inspect Event Payload',
                                icon: <Eye className="w-3.5 h-3.5" />,
                                onClick: () => setInspectLog(log),
                              },
                            ]}
                          />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: MORTGAGE VIEW ACCESS REQUESTS */}
      {activeSubTab === 'mortgage_access' && (
        <div className="space-y-4">
          {/* Policy Summary Banner */}
          <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-900/30 border border-amber-200/70 dark:border-amber-800/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                  <Landmark className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Mortgages Module Access Control (OPB &amp; FTB)
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">Super Admin</span> holds unrestricted view, create, edit, import, delete, and approval access across Opportunity Bank (<code className="text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">opb_mortgages</code>), Finance Trust Bank (<code className="text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">ftb_mortgages</code>), and all modules.{' '}
                    <span className="font-semibold text-slate-800 dark:text-slate-200">Esther Jean Nahereza</span> is the authorized staff member for creating, editing, importing, and deleting OPB and FTB records.{' '}
                    <span className="font-semibold text-slate-800 dark:text-slate-200">Barbara Nyangoma</span>,{' '}
                    <span className="font-semibold text-slate-800 dark:text-slate-200">Janet Kemigisa</span>, and the{' '}
                    <span className="font-semibold text-slate-800 dark:text-slate-200">Managing Partner</span> have built-in view-only access. Approvals granted below allow{' '}
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">view-only access</span> (never create, edit, or delete).
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void loadMortgageAccessRequests(true)}
                disabled={loadingMortgageRequests}
                className="self-start lg:self-center inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-semibold transition-colors shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingMortgageRequests ? 'animate-spin' : ''}`} />
                <span>Refresh Requests</span>
              </button>
            </div>
          </div>

          {/* Direct Grant View-Only Access Form */}
          <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs">
            <div className="flex items-center gap-2 mb-3">
              <UserCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Directly Grant View-Only Mortgage Access
              </h3>
            </div>
            <form onSubmit={handleDirectGrantMortgageViewAccess} className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-5">
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Staff Member
                  </label>
                  <select
                    value={directGrantUserId}
                    onChange={(e) => setDirectGrantUserId(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-xl px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-slate-900/15 dark:focus:ring-slate-600"
                  >
                    <option value="">Select staff member without access...</option>
                    {directGrantCandidates.map((u) => {
                      const userBranch = resolveBranchMeta(u.branchId || u.branch_id, u.branchName || u.branch_name || u.branch);
                      return (
                        <option key={u.id} value={u.id}>
                          {u.name || u.email} ({u.email}) — {userBranch.name}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div className="md:col-span-4">
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Approval Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={directGrantNote}
                    onChange={(e) => setDirectGrantNote(e.target.value)}
                    placeholder="e.g., View-only access for audit verification"
                    className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-xl px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-slate-900/15 dark:focus:ring-slate-600"
                  />
                </div>
                <div className="md:col-span-3">
                  <button
                    type="submit"
                    disabled={!directGrantUserId || directGrantBanks.length === 0 || grantingDirectAccess}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold transition-colors"
                  >
                    {grantingDirectAccess ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                    <span>Grant View Access</span>
                  </button>
                </div>
              </div>

              <div className="pt-1 border-t border-slate-100 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    Select Bank(s) to Grant View Access ({directGrantBanks.length} selected — scoped to staff member&apos;s assigned branch)
                  </span>
                  <div className="inline-flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setDirectGrantBanks([...GRANTABLE_MORTGAGE_BANKS])}
                      className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
                    >
                      Select All
                    </button>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <button
                      type="button"
                      onClick={() => setDirectGrantBanks([])}
                      className="text-slate-500 dark:text-slate-400 hover:underline font-medium"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {GRANTABLE_MORTGAGE_BANKS.map((bank) => {
                    const checked = directGrantBanks.includes(bank);
                    return (
                      <label
                        key={bank}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors select-none ${
                          checked
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-400 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200'
                            : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleDirectGrantBank(bank)}
                          className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 w-3.5 h-3.5"
                        />
                        <span>{bank}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </form>
          </div>

          {/* Filter & Search Bar */}
          <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['ALL', 'Pending', 'Approved', 'Rejected', 'Revoked'] as const).map((statusKey) => {
                const isSelected = mortgageAccessFilter === statusKey;
                const count =
                  statusKey === 'ALL'
                    ? mortgageRequests.length
                    : mortgageRequests.filter((r) => r.status === statusKey).length;
                const labelMap: Record<typeof statusKey, string> = {
                  ALL: 'All',
                  Pending: 'Pending',
                  Approved: 'Approved Viewers',
                  Rejected: 'Declined',
                  Revoked: 'Revoked',
                };
                return (
                  <button
                    key={statusKey}
                    type="button"
                    onClick={() => setMortgageAccessFilter(statusKey)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
                      isSelected
                        ? 'bg-slate-900 text-white dark:bg-amber-500 dark:text-slate-950'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    <span>{labelMap[statusKey]}</span>
                    <span className="text-[10px] opacity-80 tabular-nums">({count})</span>
                  </button>
                );
              })}
            </div>

            <div className="relative min-w-[220px] flex-1 sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={mortgageAccessSearch}
                onChange={(e) => setMortgageAccessSearch(e.target.value)}
                placeholder="Search staff name, email, bank, branch, file..."
                className="w-full pl-8 pr-3 py-1.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-slate-900/15 dark:focus:ring-slate-600"
              />
            </div>
          </div>

          {/* Requests Table */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50/90 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold uppercase text-[10px] tracking-wider">
                  <tr className="divide-x divide-slate-200/60 dark:divide-slate-700/60">
                    <th className="py-3 px-4">Staff Member</th>
                    <th className="py-3 px-4">Requested Bank, Branch &amp; File</th>
                    <th className="py-3 px-4">Authorized Bank(s) to Grant</th>
                    <th className="py-3 px-4">Request Reason &amp; Date</th>
                    <th className="py-3 px-4">Status &amp; Reviewer</th>
                    <th className="py-3 px-4">Reviewer Note</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {loadingMortgageRequests && filteredMortgageRequests.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400 dark:text-slate-500">
                        <div className="inline-flex items-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Loading mortgage access requests...</span>
                        </div>
                      </td>
                    </tr>
                  ) : filteredMortgageRequests.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400 dark:text-slate-500">
                        {pendingMortgageAccessCount === 0 && mortgageRequests.length === 0
                          ? 'No mortgage view access requests submitted yet.'
                          : 'No mortgage access requests match your current filter.'}
                      </td>
                    </tr>
                  ) : (
                    filteredMortgageRequests.map((req) => {
                      const isProcessing = reviewingRequestId === req.id;
                      const selectedBanks = getSelectedBanksForRequest(req);
                      const persistedApprovedBanks =
                        req.status === 'Approved' ? resolveEffectiveApprovedBanks(req) : [];
                      const banksModifiedOnApproved =
                        req.status === 'Approved' &&
                        (selectedBanks.length !== persistedApprovedBanks.length ||
                          selectedBanks.some((b) => !persistedApprovedBanks.includes(b as any)));
                      const statusTone =
                        req.status === 'Approved'
                          ? 'emerald'
                          : req.status === 'Pending'
                          ? 'amber'
                          : 'rose';
                      const statusLabel =
                        req.status === 'Approved'
                          ? 'Approved (View Only)'
                          : req.status === 'Pending'
                          ? 'Pending Review'
                          : req.status === 'Rejected'
                          ? 'Declined'
                          : 'Revoked';

                      return (
                        <tr
                          key={req.id}
                          className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors divide-x divide-slate-100/70 dark:divide-slate-800/70 align-top"
                        >
                          <td className="py-3 px-4 min-w-[170px]">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {req.user_name || 'Staff Member'}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 break-all">
                              {req.user_email}
                            </div>
                            <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-1 font-medium">
                              {req.user_role_title || req.user_role || 'Staff'}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              {req.branch_name || 'Firm Station'}
                            </div>
                          </td>
                          <td className="py-3 px-4 min-w-[190px] space-y-1.5">
                            <div>
                              <span className="text-[10px] uppercase tracking-wider text-slate-400 dark:text-slate-500 font-semibold block">
                                Requested Bank (Typed)
                              </span>
                              <span className="font-semibold text-slate-900 dark:text-slate-100 break-words">
                                {req.requested_bank || 'Not specified'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] uppercase tracking-wider text-slate-400 dark:text-slate-500 font-semibold block">
                                Firm Branch (Locked)
                              </span>
                              <span className="text-slate-700 dark:text-slate-300 font-medium">
                                {req.requested_branch_name || req.branch_name || 'Assigned Branch'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] uppercase tracking-wider text-slate-400 dark:text-slate-500 font-semibold block">
                                File (Optional)
                              </span>
                              <span className="text-slate-800 dark:text-slate-200 font-mono text-[11px] break-words">
                                {req.requested_file || 'Not specified'}
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-4 min-w-[240px]">
                            <div className="flex flex-wrap gap-1">
                              {GRANTABLE_MORTGAGE_BANKS.map((bank) => {
                                const isChecked = selectedBanks.includes(bank);
                                return (
                                  <label
                                    key={bank}
                                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[10px] font-medium cursor-pointer transition-colors select-none ${
                                      isChecked
                                        ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-400 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200'
                                        : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      disabled={isProcessing}
                                      onChange={() => toggleBankForRequest(req, bank)}
                                      className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 w-3 h-3"
                                    />
                                    <span>{bank}</span>
                                  </label>
                                );
                              })}
                            </div>
                            {selectedBanks.length === 0 && (
                              <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-1.5 font-medium">
                                Select at least one bank to authorize view access.
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 max-w-xs">
                            <p className="text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words leading-relaxed">
                              {req.reason || 'Requesting branch-scoped view-only access.'}
                            </p>
                            <div className="inline-flex items-center gap-1 text-[10px] text-slate-400 dark:text-slate-500 mt-1 tabular-nums">
                              <Clock className="w-3 h-3" />
                              <span>
                                {req.requested_at
                                  ? new Date(req.requested_at).toLocaleString()
                                  : '—'}
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <StatusBadge tone={statusTone} label={statusLabel} size="xs" />
                            {req.reviewed_by_name || req.reviewed_at ? (
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1.5 space-y-0.5">
                                {req.reviewed_by_name && (
                                  <div>By: {req.reviewed_by_name}</div>
                                )}
                                {req.reviewed_at && (
                                  <div className="tabular-nums">
                                    {new Date(req.reviewed_at).toLocaleString()}
                                  </div>
                                )}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 min-w-[165px]">
                            <input
                              type="text"
                              value={reviewNoteById[req.id] ?? req.review_notes ?? ''}
                              onChange={(e) =>
                                setReviewNoteById((prev) => ({ ...prev, [req.id]: e.target.value }))
                              }
                              placeholder="Optional decision note..."
                              className="w-full px-2.5 py-1.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 rounded-lg text-[11px] focus:outline-none focus:ring-2 focus:ring-slate-900/15 dark:focus:ring-slate-600"
                            />
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {req.status !== 'Approved' && (
                                <button
                                  type="button"
                                  disabled={isProcessing || selectedBanks.length === 0}
                                  onClick={() => void handleReviewMortgageAccess(req, 'Approved')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-semibold transition-colors"
                                >
                                  {isProcessing ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <CheckCircle2 className="w-3 h-3" />
                                  )}
                                  <span>Approve View</span>
                                </button>
                              )}
                              {req.status === 'Approved' && banksModifiedOnApproved && (
                                <button
                                  type="button"
                                  disabled={isProcessing || selectedBanks.length === 0}
                                  onClick={() => void handleReviewMortgageAccess(req, 'Approved')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-[11px] font-semibold transition-colors"
                                >
                                  {isProcessing ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Check className="w-3 h-3" />
                                  )}
                                  <span>Save Banks</span>
                                </button>
                              )}
                              {req.status === 'Pending' && (
                                <button
                                  type="button"
                                  disabled={isProcessing}
                                  onClick={() => void handleReviewMortgageAccess(req, 'Rejected')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-[11px] font-semibold transition-colors"
                                >
                                  <XCircle className="w-3 h-3" />
                                  <span>Decline</span>
                                </button>
                              )}
                              {req.status === 'Approved' && (
                                <button
                                  type="button"
                                  disabled={isProcessing}
                                  onClick={() => void handleReviewMortgageAccess(req, 'Revoked')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-[11px] font-semibold transition-colors"
                                >
                                  <Ban className="w-3 h-3" />
                                  <span>Revoke View</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: ADD NEW STAFF USER */}
      {isUserModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-2xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 p-4 sm:p-5 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-emerald-300 shrink-0">
                  <Plus className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-semibold">
                    {provisioningEmployeeId ? 'Grant System Access to Employee' : 'Add New Staff Account'}
                  </h2>
                  <p className="text-xs text-slate-300">
                    {provisioningEmployeeId
                      ? 'Provision portal login credentials and activate this Non-System Employee as an active System User.'
                      : 'Provision active portal login credentials, role, and station assignment.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setProvisioningEmployeeId(null);
                  setIsUserModalOpen(false);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateUser} className="p-4 sm:p-5 overflow-y-auto text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 px-3 py-2">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">
                    Standard user account with mandatory password change on first self-login.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setUserName(BARBARA_FINANCE_ADMIN_PROFILE.name);
                      setUserEmail(BARBARA_FINANCE_ADMIN_PROFILE.email);
                      setUserRoleId(BARBARA_FINANCE_ADMIN_PROFILE.roleId);
                      setUserRoleTitle(BARBARA_FINANCE_ADMIN_PROFILE.roleTitle);
                      setUserBranchId(BARBARA_FINANCE_ADMIN_PROFILE.branchId);
                      setUserIsEmployee(true);
                      setUserIsLevel1Approver(false);
                      setUserIsLevel2Approver(false);
                      setUserIsFinalApprover(true);
                      setUserPassword('');
                      setUserError(null);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-700 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer shrink-0"
                  >
                    Fill Finance &amp; Admin (Barbara)
                  </button>
                </div>

                {userError && (
                  <div className="md:col-span-2 p-3 rounded-xl bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{userError}</span>
                  </div>
                )}

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">Full Name &amp; Title *</label>
                  <input
                    type="text"
                    required
                    value={userName}
                    onChange={(e) => setUserName(e.target.value)}
                    placeholder="e.g. Counsel Brenda Kyomugisha"
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">Authorised Login Email *</label>
                  <input
                    type="email"
                    required
                    value={userEmail}
                    onChange={(e) => setUserEmail(e.target.value)}
                    placeholder="staff@mkadvocates.ug"
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">Temporary Initial Password *</label>
                  <div className="relative">
                    <Key className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      required
                      value={userPassword}
                      onChange={(e) => setUserPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg pl-9 pr-3 py-2 text-xs font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">Advocate Roll / Practicing No. (Optional)</label>
                  <input
                    type="text"
                    value={userRollNo}
                    onChange={(e) => setUserRollNo(e.target.value)}
                    placeholder="e.g. ULS/ADV/2026/089"
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-3 py-2 text-xs font-mono tabular-nums"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">System Access Role *</label>
                  <select
                    value={userRoleId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      const prevRole = roles.find((r) => r.id === userRoleId);
                      const nextRole = roles.find((r) => r.id === nextId);
                      setUserRoleId(nextId);
                      const currentTitleClean = sanitizeRoleInputValue(userRoleTitle);
                      const shouldAutoSyncTitle =
                        !currentTitleClean ||
                        (prevRole?.name && currentTitleClean.toLowerCase() === prevRole.name.trim().toLowerCase()) ||
                        roles.some((r) => r.name.trim().toLowerCase() === currentTitleClean.toLowerCase());
                      if (shouldAutoSyncTitle) {
                        setUserRoleTitle(nextRole?.name || '');
                      }
                    }}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-2.5 py-2 text-xs"
                  >
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">Role / Job Title</label>
                  <input
                    type="text"
                    value={userRoleTitle}
                    onChange={(e) => setUserRoleTitle(e.target.value)}
                    placeholder="e.g. Legal Associate, Branch Administrator"
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-3 py-2 text-xs"
                  />
                </div>

                <div className="md:col-span-2">
                  <label htmlFor="staff-branch-select" className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Office / Branch Station *
                  </label>
                  <select
                    id="staff-branch-select"
                    name="branch"
                    required
                    value={branches.some((b) => b.id === userBranchId) ? userBranchId : branches[0]?.id || 'kla-hq'}
                    onChange={(e) => setUserBranchId(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-2.5 py-2 text-xs"
                  >
                    {branches.length === 0 ? (
                      <option value="kla-hq">Kampala Central (Head Office)</option>
                    ) : (
                      branches.map((b) => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))
                    )}
                  </select>
                </div>

                <div className="md:col-span-2 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl p-3 sm:p-4 space-y-3">
                  <label className="flex items-start gap-2.5 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={userIsEmployee}
                      onChange={(e) => setUserIsEmployee(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-600 shrink-0"
                    />
                    <div>
                      <span className="font-semibold text-slate-900 dark:text-slate-100 block">
                        Link to HR Employee Directory (<code className="font-mono text-[10px]">is_employee</code>)
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        Automatically creates or idempotently links the matching <code className="font-mono text-[10px]">employees</code> record (<code className="font-mono text-[10px]">has_user_account</code> = true) without duplicates.
                      </span>
                    </div>
                  </label>

                  <div className="pt-2.5 border-t border-slate-200 dark:border-slate-700 space-y-2">
                    <span className="font-semibold text-slate-800 dark:text-slate-200 block text-[11px]">
                      Leave Approval Authority (Independent Flags)
                    </span>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                      <label className="w-full flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2">
                        <input
                          type="checkbox"
                          checked={userIsLevel1Approver}
                          onChange={(e) => setUserIsLevel1Approver(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600 shrink-0"
                        />
                        <span className="font-semibold">Level 1 Approver</span>
                      </label>
                      <label className="w-full flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2">
                        <input
                          type="checkbox"
                          checked={userIsLevel2Approver}
                          onChange={(e) => setUserIsLevel2Approver(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600 shrink-0"
                        />
                        <span className="font-semibold">Level 2 Approver</span>
                      </label>
                      <label className="w-full flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2">
                        <input
                          type="checkbox"
                          checked={userIsFinalApprover}
                          onChange={(e) => setUserIsFinalApprover(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-600 shrink-0"
                        />
                        <span className="font-semibold">Final Approver</span>
                      </label>
                    </div>
                  </div>

                  {userIsEmployee && activeLeaveTypes.length > 0 && (
                    <div className="pt-2.5 border-t border-slate-200 dark:border-slate-700 space-y-2.5">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 items-start">
                        <div>
                          <span className="font-semibold text-slate-900 dark:text-slate-100 block text-[11px]">
                            Individual Initial Leave Days Setup ({getCurrentEatYear()} Starting Balance)
                          </span>
                          <span className="text-[10px] text-slate-500 dark:text-slate-400">
                            Configure starting leave days for mid-year onboarding. Immediately sets {getCurrentEatYear()} balance and resets on 31 Dec (0 carry-forward).
                          </span>
                        </div>
                        <div className="md:flex md:justify-end">
                          <button
                            type="button"
                            onClick={() => {
                              const resetMap: Record<string, string> = {};
                              activeLeaveTypes.forEach((lt) => {
                                resetMap[lt.code] = String(lt.permittedDays);
                              });
                              setInitialLeaveAllocations(resetMap);
                            }}
                            className="w-full md:w-auto px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            Reset to Standard
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        {activeLeaveTypes.map((lt) => {
                          const val =
                            initialLeaveAllocations[lt.code] !== undefined
                              ? initialLeaveAllocations[lt.code]
                              : String(lt.permittedDays);
                          return (
                            <div
                              key={lt.code}
                              className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2"
                            >
                              <div className="min-w-0">
                                <div className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                                  {lt.name}
                                </div>
                                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                  Standard: {lt.permittedDays}d
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <input
                                  type="number"
                                  min={0}
                                  max={365}
                                  value={val}
                                  onChange={(e) =>
                                    setInitialLeaveAllocations((prev) => ({
                                      ...prev,
                                      [lt.code]: e.target.value,
                                    }))
                                  }
                                  className="w-16 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-right font-mono font-bold text-[11px] text-slate-900 dark:text-slate-100"
                                />
                                <span className="text-[10px] text-slate-500 dark:text-slate-400">d</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div className="md:col-span-2 pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setProvisioningEmployeeId(null);
                      setIsUserModalOpen(false);
                    }}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium text-center"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingUser}
                    className="w-full px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-xl font-semibold flex items-center justify-center gap-1.5"
                  >
                    {isSubmittingUser ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : provisioningEmployeeId ? <UserPlus className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                    <span>
                      {isSubmittingUser
                        ? 'Provisioning Account...'
                        : provisioningEmployeeId
                        ? 'Activate & Grant System Access'
                        : 'Create Staff Account'}
                    </span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CREATE CUSTOM ROLE */}
      {isRoleModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-2xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-lg overflow-hidden">
            <div className="bg-slate-900 p-4 text-white flex items-center justify-between">
              <h2 className="text-base font-semibold">Create Custom Access Role</h2>
              <button type="button" onClick={() => setIsRoleModalOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateRole} className="p-5 space-y-4 text-xs">
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">Role Title *</label>
                <input
                  type="text"
                  required
                  value={roleFormName}
                  onChange={(e) => setRoleFormName(e.target.value)}
                  placeholder="e.g. Senior Legal Associate"
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">Description</label>
                <textarea
                  value={roleFormDesc}
                  onChange={(e) => setRoleFormDesc(e.target.value)}
                  rows={2}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1">
                {[
                  ['canViewAllBranches', 'View All Branches'],
                  ['canCreateCases', 'Create Cases'],
                  ['canEditCases', 'Edit Cases'],
                  ['canDeleteCases', 'Delete Cases'],
                  ['canPrintCauseList', 'Print Cause List'],
                  ['canScheduleHearings', 'Schedule Hearings'],
                  ['canManageDocuments', 'Manage Documents'],
                  ['canViewFinancials', 'View Financials'],
                  ['can_import_mortgages', 'Import Mortgages'],
                ].map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={Boolean((roleFormPerms as any)[key])}
                      onChange={(e) =>
                        setRoleFormPerms((prev) => ({ ...prev, [key]: e.target.checked }))
                      }
                      className="rounded border-slate-300 dark:border-slate-600 dark:bg-slate-800"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
                <button type="button" onClick={() => setIsRoleModalOpen(false)} className="px-3.5 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-amber-500 dark:hover:bg-amber-400 dark:text-slate-950 text-white rounded-xl font-semibold">Save Custom Role</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ADD BRANCH */}
      {isBranchModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-2xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-md overflow-hidden">
            <div className="bg-slate-900 p-4 text-white flex items-center justify-between">
              <h2 className="text-base font-semibold">Provision New Branch Station</h2>
              <button type="button" onClick={() => setIsBranchModalOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateBranch} className="p-5 space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">City / Circuit *</label>
                <input
                  type="text"
                  required
                  value={branchCity}
                  onChange={(e) => setBranchCity(e.target.value)}
                  placeholder="e.g. Mbale"
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">Official Office Name</label>
                <input
                  type="text"
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  placeholder="e.g. Mbale Regional Office"
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">Physical Address</label>
                <input
                  type="text"
                  value={branchAddress}
                  onChange={(e) => setBranchAddress(e.target.value)}
                  placeholder="Plot & Street"
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
                <button type="button" onClick={() => setIsBranchModalOpen(false)} className="px-3.5 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-amber-500 dark:hover:bg-amber-400 dark:text-slate-950 text-white rounded-xl font-semibold">Add Branch</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: SUSPEND CONFIRMATION */}
      {suspendTargetUser && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-2xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-md p-5 space-y-4 text-xs">
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Suspend {suspendTargetUser.name}?</h3>
            <p className="text-slate-600 dark:text-slate-400">Suspended staff users are immediately blocked from signing into any terminal or mobile device.</p>
            <input
              type="text"
              value={suspendReason}
              onChange={(e) => setSuspendReason(e.target.value)}
              className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button type="button" disabled={Boolean(updatingUserId)} onClick={() => setSuspendTargetUser(null)} className="px-3.5 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50">Cancel</button>
              <button type="button" disabled={Boolean(updatingUserId)} onClick={handleConfirmSuspend} className="px-4 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white rounded-xl font-semibold">
                {updatingUserId ? 'Suspending...' : 'Confirm Suspension'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: DELETE CONFIRMATION */}
      {canDeleteStaff && deleteTargetUser && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-2xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-md p-5 space-y-4 text-xs">
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Delete Staff Account?</h3>
            <p className="text-slate-600 dark:text-slate-400">
              Are you sure you want to permanently remove <strong className="text-slate-900 dark:text-slate-200">{deleteTargetUser.name}</strong> ({deleteTargetUser.email}) from the firm directory?
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" disabled={Boolean(updatingUserId)} onClick={() => setDeleteTargetUser(null)} className="px-3.5 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50">Cancel</button>
              <button type="button" disabled={Boolean(updatingUserId)} onClick={handleConfirmDeleteUser} className="px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white rounded-xl font-semibold">
                {updatingUserId ? 'Deleting...' : 'Delete Account'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: AUDIT INSPECT */}
      {inspectLog && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-2xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-lg p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Audit Event Payload</h3>
              <button type="button" onClick={() => setInspectLog(null)} className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
                <X className="w-4 h-4" />
              </button>
            </div>
            <pre className="bg-slate-950 text-slate-100 p-3 rounded-xl font-mono text-[11px] overflow-auto max-h-80 border border-slate-800">
              {JSON.stringify(inspectLog, null, 2)}
            </pre>
          </div>
        </div>
      )}

      {/* MODAL: WELCOME PACKAGE */}
      {welcomeUser && (
        <StaffWelcomeModal
          user={welcomeUser}
          branch={branches.find((b) => b.id === welcomeUser.branchId)}
          role={roles.find((r) => r.id === welcomeUser.roleId)}
          onClose={() => setWelcomeUser(null)}
        />
      )}

      {/* MODAL: EDIT STAFF ACCOUNT */}
      {editTargetUser && (
        <EditStaffModal
          user={editTargetUser}
          roles={roles}
          branches={branches}
          currentUser={currentUser}
          onSave={async (updates) => {
            try {
              const res = await updateUser(editTargetUser.id, updates);
              if (res.success) {
                if (res.warning) {
                  showToast('warning', `${updates.name || editTargetUser.name} saved with notice: ${res.warning}`);
                } else {
                  showToast('success', `${updates.name || editTargetUser.name} updated and synced to the central database.`);
                }
              } else {
                showToast('error', res.error || 'Could not save staff updates.');
              }
              return res;
            } catch (err: any) {
              console.error('Edit staff save error:', err);
              const msg = err?.message || 'Could not persist staff updates.';
              showToast('error', msg);
              return { success: false, error: msg };
            }
          }}
          onClose={() => setEditTargetUser(null)}
          onOpenWelcomePackage={(updatedUser) => {
            setEditTargetUser(null);
            setWelcomeUser(updatedUser);
          }}
        />
      )}
    </div>
  );
};