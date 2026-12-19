import React, { createContext, useContext, useState, useEffect, useMemo, useRef } from 'react';
import {
  User,
  Branch,
  CaseItem,
  CourtHearing,
  PleadingDocument,
  SyncLog,
  ConflictCheckResult,
  FileMovementRecord,
  ProgressiveNote,
  CustomRole,
  RolePermissions,
  SystemSettings,
  AuditLog,
  StaffDiaryEntry,
  StaffDiaryEntryType,
  resolveRoleDisplayTitle,
  sanitizeRoleInputValue,
} from '../types';
import {
  INITIAL_BRANCHES,
  INITIAL_USERS,
  DEMO_USERS,
  INITIAL_CASES,
  INITIAL_HEARINGS,
  INITIAL_DOCUMENTS,
  INITIAL_SYNC_LOGS,
  DEFAULT_ROLES,
} from '../data/initialData';
import { DEFAULT_SYSTEM_SETTINGS, DEFAULT_REQUISITION_SETTINGS } from '../data/defaultSettings';
import { DEFAULT_UGANDA_HOLIDAYS, setConfiguredPublicHolidays } from '../utils/ugandaHolidays';
import {
  sanitizeRequisitionStandardItems,
  setConfiguredRequisitionStandardItems,
  fetchRequisitionSettingsFromPocketBase,
  saveRequisitionSettingsToPocketBase,
} from '../lib/cashRequisitionStore';
import { cleanCaseNumber } from '../utils/caseNumber';
import { recordCurrentUserSession } from '../services/sessionService';
import {
  pb,
  formatPocketBaseError,
  isValidPocketBaseId,
  escapePbFilterValue,
  invalidatePbCache,
} from '../lib/pocketbase';
import {
  STAFF_EMPLOYEES_UPDATED_EVENT,
  isPlaceholderFirmStaffRecord,
} from '../lib/staffEmployeeLink';
import {
  isDeletedUserMatch,
  readDeletedUsersLocally,
  readLocalHrOverrides,
} from '../lib/staffDirectory';
import {
  caseMatchesStaffMember,
  extractCaseAdvocateIds,
  extractCaseAdvocateNames,
  type StaffCaseIdentity,
} from '../utils/staffCaseMatching';
import {
  SupabaseService,
  isSupabaseConfigured,
  mapRowToCase,
  mapRowToUser,
  generateUuid,
  resolveBranchId,
  resolveBranchMeta,
  resolveUserRoleMeta,
  handleSaveStaff,
  isUserAdmin,
  isManagingPartnerUser,
  isStrictSuperAdmin,
  isOnlySuperAdmin,
  isUserBranchAdmin,
  isAdminFinanceAssistant,
  isFinanceAssistant,
  isUserLawyer,
  isBranchStaff,
  canUserViewAllBranches,
  canUserModifyCase,
  canUserAddCaseNote,
  isKampalaCaseEditAdminUser,
  isKampalaBranch,
  isProgressiveNotesOnlyCaseUpdate,
  cacheUserProfile,
  clearCachedUserProfile,
  getCachedUserProfile,
  getEffectiveUser,
  ensureAuthUserProfileBranch,
} from '../lib/supabase';
import {
  hasEffectiveMortgageBankAccess,
  getEffectiveDefaultMortgageBankForUser,
} from '../services/mortgageAccessService';
import { showCleanMessage } from '../utils/notification';


export type MortgageViewAction = 'workspace' | 'add' | 'import';

export type NavigationTab = 
  | 'dashboard'
  | 'my_workspace'
  | 'catalogue' 
  | 'clients'
  | 'causelist' 
  | 'synchub' 
  | 'conflicts' 
  | 'documents' 
  | 'analytics'
  | 'roles'
  | 'settings'
  | 'debt_recovery'
  | 'mortgages'
  | 'branches'
  | 'legal_team'
  | 'hr'
  | 'approvals'
  | 'cash_requisitions'
  | 'messenger'
  | 'mail'
  | 'announcements'
  | 'audit_trail';

const ROUTE_TO_TAB_MAP: Array<{ prefix: string; tab: NavigationTab; mortgageAction?: MortgageViewAction }> = [
  { prefix: '/litigation/cases', tab: 'catalogue' },
  { prefix: '/litigation/clients', tab: 'clients' },
  { prefix: '/litigation/deadlines', tab: 'causelist' },
  { prefix: '/mortgages/bank-workspace', tab: 'mortgages', mortgageAction: 'workspace' },
  { prefix: '/mortgages/add', tab: 'mortgages', mortgageAction: 'add' },
  { prefix: '/mortgages/import', tab: 'mortgages', mortgageAction: 'import' },
  { prefix: '/mortgages', tab: 'mortgages', mortgageAction: 'workspace' },
  { prefix: '/debt-recovery', tab: 'debt_recovery' },
  { prefix: '/branches', tab: 'branches' },
  { prefix: '/legal-team', tab: 'legal_team' },
  { prefix: '/documents', tab: 'documents' },
  { prefix: '/conflicts', tab: 'conflicts' },
  { prefix: '/analytics', tab: 'analytics' },
  { prefix: '/sync-hub', tab: 'synchub' },
  { prefix: '/roles', tab: 'roles' },
  { prefix: '/hr', tab: 'hr' },
  { prefix: '/approvals', tab: 'approvals' },
  { prefix: '/cash-requisitions', tab: 'cash_requisitions' },
  { prefix: '/messenger', tab: 'messenger' },
  { prefix: '/mail', tab: 'mail' },
  { prefix: '/announcements', tab: 'announcements' },
  { prefix: '/audit-trail', tab: 'audit_trail' },
  { prefix: '/settings', tab: 'settings' },
  { prefix: '/my-workspace', tab: 'my_workspace' },
  { prefix: '/dashboard', tab: 'dashboard' },
];

export const getRoutePathForTab = (
  tab: NavigationTab,
  options?: { staffKey?: string | null; mortgageAction?: MortgageViewAction }
): string => {
  switch (tab) {
    case 'dashboard':
      return '/dashboard';
    case 'my_workspace':
      return '/my-workspace';
    case 'catalogue':
      return '/litigation/cases';
    case 'clients':
      return '/litigation/clients';
    case 'causelist':
      return '/litigation/deadlines';
    case 'mortgages':
      if (options?.mortgageAction === 'add') return '/mortgages/add';
      if (options?.mortgageAction === 'import') return '/mortgages/import';
      return '/mortgages/bank-workspace';
    case 'debt_recovery':
      return '/debt-recovery';
    case 'branches':
      return '/branches';
    case 'legal_team':
      return options?.staffKey ? `/legal-team/${encodeURIComponent(options.staffKey)}` : '/legal-team';
    case 'documents':
      return '/documents';
    case 'conflicts':
      return '/conflicts';
    case 'analytics':
      return '/analytics';
    case 'synchub':
      return '/sync-hub';
    case 'roles':
      return '/roles';
    case 'hr':
      return '/hr';
    case 'approvals':
      return '/approvals';
    case 'cash_requisitions':
      return '/cash-requisitions';
    case 'messenger':
      return '/messenger';
    case 'mail':
      return '/mail';
    case 'announcements':
      return '/announcements';
    case 'audit_trail':
      return '/audit-trail';
    case 'settings':
      return '/settings';
    default:
      return '/dashboard';
  }
};

const parsePathnameRoute = (pathname: string): {
  tab: NavigationTab;
  staffKey: string | null;
  mortgageAction: MortgageViewAction;
} => {
  const clean = (pathname || '/').replace(/\/+$/, '') || '/';
  if (clean.startsWith('/legal-team/')) {
    const rawKey = clean.slice('/legal-team/'.length);
    let decoded = rawKey;
    try {
      decoded = decodeURIComponent(rawKey);
    } catch {
      decoded = rawKey;
    }
    return { tab: 'legal_team', staffKey: decoded || null, mortgageAction: 'workspace' };
  }
  const match = ROUTE_TO_TAB_MAP.find((r) => clean === r.prefix || clean.startsWith(`${r.prefix}/`));
  if (match) {
    return {
      tab: match.tab,
      staffKey: null,
      mortgageAction: match.mortgageAction || 'workspace',
    };
  }
  return { tab: 'dashboard', staffKey: null, mortgageAction: 'workspace' };
};

interface AppContextType {
  currentUser: User;
  setCurrentUser: (user: User) => void;
  availableUsers: User[];
  
  // Dynamic System Settings & Entry Requirements (Super Admin)
  systemSettings: SystemSettings;
  updateSystemSettings: (updates: Partial<SystemSettings> | ((prev: SystemSettings) => SystemSettings)) => void;
  resetSystemSettingsToDefault: () => void;
  
  // Security & Authentication
  isAuthenticated: boolean;
  login: (identifier: string, pass: string) => Promise<{ success: boolean; error?: string; requirePasswordChange?: boolean; user?: User }>;
  handleLoginSuccess: (data: { user: any; profile: any }) => User;
  logout: () => void;
  
  // Custom Roles & Permissions
  roles: CustomRole[];
  userPermissions: RolePermissions;
  addCustomRole: (roleData: Omit<CustomRole, 'id' | 'isSystem'>) => void;
  updateCustomRole: (roleId: string, updates: Partial<CustomRole>) => void;
  deleteCustomRole: (roleId: string) => boolean;
  assignUserRole: (userId: string, roleId: string) => Promise<{ success: boolean; error?: string; warning?: string }>;
  
  // User Management (Super Admin)
  addUser: (userData: Partial<User>) => Promise<{ success: boolean; error?: string; warning?: string; supabaseSynced?: boolean; user?: User }>;
  updateUser: (userId: string, updates: Partial<User>) => Promise<{ success: boolean; error?: string; warning?: string }>;
  handleSaveStaff: (userId: string, newName: string, newRole: string, newBranchId?: string, options?: any) => Promise<{ success: boolean; error?: string }>;
  updateUserPassword: (userId: string, newPass: string, oldPassword?: string) => Promise<{ success: boolean; error?: string }>;
  toggleSuspendUser: (userId: string, reason?: string) => Promise<{ success: boolean; error?: string }>;
  deleteUser: (userId: string) => Promise<boolean>;
  refreshStaffFromSupabase: (forceRefresh?: boolean) => Promise<void>;
  fetchUsers: (forceRefresh?: boolean) => Promise<void>;
  fetchUserProfile: (targetUserId?: string) => Promise<User | null>;

  // Central Server & Multi-Device Sync
  isServerConnected: boolean;
  isCpanelMigrationModalOpen: boolean;
  setIsCpanelMigrationModalOpen: (open: boolean) => void;

  // Branch Management (Super Admin)
  branches: Branch[];
  selectedBranchFilter: string; // 'all' or branchId
  setSelectedBranchFilter: (branchId: string) => void;
  selectedLawyerFilter: string; // 'all' or lawyer name
  setSelectedLawyerFilter: (lawyer: string) => void;
  selectedCaseStaffFilter: StaffCaseIdentity | null;
  setSelectedCaseStaffFilter: (staff: StaffCaseIdentity | null) => void;
  addBranch: (branchData: Partial<Branch>) => void;
  updateBranch: (branchId: string, updates: Partial<Branch>) => void;
  deleteBranch: (branchId: string) => boolean;
  
  activeTab: NavigationTab;
  setActiveTab: (tab: NavigationTab) => void;
  navigateToRoute: (
    tab: NavigationTab,
    options?: {
      staffKey?: string | null;
      mortgageAction?: MortgageViewAction;
      branchId?: string;
      staffFilter?: StaffCaseIdentity | null;
      pushUrl?: boolean;
    }
  ) => void;
  mortgageAction: MortgageViewAction;
  mortgageActionNonce: number;
  triggerMortgageAction: (action: MortgageViewAction) => void;
  selectedMortgageBank: string;
  setSelectedMortgageBank: (bank: string) => void;
  openMortgageBank: (bank: string, action?: MortgageViewAction) => void;
  selectedStaffKey: string | null;
  setSelectedStaffKey: (staffKey: string | null, pushUrl?: boolean) => void;
  staffDiaryEntries: StaffDiaryEntry[];
  addStaffDiaryEntry: (entry: Omit<StaffDiaryEntry, 'id' | 'createdAt'>) => StaffDiaryEntry;
  updateStaffDiaryEntry: (id: string, updates: Partial<StaffDiaryEntry>) => void;
  deleteStaffDiaryEntry: (id: string) => void;
  toggleStaffDiaryComplete: (id: string) => void;
  
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  
  cases: CaseItem[];
  filteredCases: CaseItem[];
  selectedCase: CaseItem | null;
  setSelectedCase: (item: CaseItem | null) => void;
  
  hearings: CourtHearing[];
  documents: PleadingDocument[];
  syncLogs: SyncLog[];
  auditLogs: AuditLog[];
  refreshAuditLogs: () => Promise<void>;
  
  isSyncing: boolean;
  lastGlobalSync: string;
  
  // Modals & Panels
  isMobileMenuOpen: boolean;
  setIsMobileMenuOpen: (open: boolean) => void;
  isNewCaseModalOpen: boolean;
  setIsNewCaseModalOpen: (open: boolean) => void;
  isImportModalOpen: boolean;
  setIsImportModalOpen: (open: boolean) => void;
  isAuthModalOpen: boolean;
  setIsAuthModalOpen: (open: boolean) => void;
  authMode: 'login' | 'register' | 'forgot' | 'reset';
  setAuthMode: (mode: 'login' | 'register' | 'forgot' | 'reset') => void;
  
  // Actions
  triggerManualSync: (branchId?: string) => Promise<void>;
  refreshCasesFromSupabase: (options?: { forceRefresh?: boolean }) => Promise<void>;
  fetchFreshDataFromSupabase: (options?: { forceRefresh?: boolean; userOverride?: User; branchIdOverride?: string }) => Promise<void>;
  syncPendingCasesToCloud: () => Promise<{ synced: number; failed: number; error?: string }>;
  addCase: (caseData: any) => Promise<CaseItem | null>;
  updateCase: (caseId: string, updatedData: Partial<CaseItem>) => Promise<CaseItem | null>;
  deleteCase: (caseId: string) => Promise<boolean>;
  updateCaseStage: (caseId: string, newStage: any) => Promise<boolean>;
  transferCaseToBranch: (caseId: string, targetBranchId: string, reason: string) => Promise<boolean>;
  addHearing: (hearingData: Omit<CourtHearing, 'id'>) => void;
  updateHearingOutcome: (hearingId: string, outcome: { status: 'Completed' | 'Adjourned' | 'Part-Heard'; courtNotes: string; nextHearingDate?: string; nextDirections?: string }) => void;
  addDocument: (docData: Omit<PleadingDocument, 'id'>) => void;
  runConflictCheck: (query: string) => ConflictCheckResult;
  exportCatalogueToCsv: () => void;
  importCasesFromExcel: (
    imported: any[], 
    onProgress?: (processed: number, total: number) => void
  ) => Promise<{ success: boolean; count: number; error?: string }>;
  addFileMovement: (caseId: string, movement: Omit<FileMovementRecord, 'id' | 'timestamp'>) => Promise<boolean>;
  addProgressiveNote: (caseId: string, note: Omit<ProgressiveNote, 'id' | 'timestamp'>) => Promise<boolean>;
  
  // Print Views
  printableCauseDate: string | null;
  setPrintableCauseDate: (date: string | null) => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

const LOCAL_STORAGE_KEY_CASES = 'mk_case_catalogue_cases_v2';
const LOCAL_STORAGE_KEY_HEARINGS = 'mk_case_catalogue_hearings_v2';
const LOCAL_STORAGE_KEY_DOCS = 'mk_case_catalogue_docs_v2';
const LOCAL_STORAGE_KEY_USER = 'mk_case_catalogue_user_v2';
const LOCAL_STORAGE_KEY_AUTH = 'mk_case_catalogue_auth_v4';
const LOCAL_STORAGE_KEY_ROLES = 'mk_case_catalogue_roles_v3';
const LOCAL_STORAGE_KEY_USERS = 'mk_case_catalogue_users_v3';
const LOCAL_STORAGE_KEY_BRANCHES = 'mk_case_catalogue_branches_v3';
const LOCAL_STORAGE_KEY_STAFF_DIARY = 'mk_staff_diary_entries_v1';

const EMPTY_USER: User = {
  id: '',
  name: 'Authorised Staff',
  email: '',
  role: 'lawyer',
  roleId: '',
  roleTitle: 'Unauthenticated User',
  branchId: 'kla-hq',
  branchName: 'Kampala Central (Head Office)',
  isSuperAdmin: false,
  isBranchAdmin: false,
};

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Authentication & Security state - initialized from localStorage or sessionStorage for mobile/cross-tab compatibility
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    try {
      if (localStorage.getItem(LOCAL_STORAGE_KEY_AUTH) === 'true') return true;
    } catch (e) {}
    try {
      if (sessionStorage.getItem(LOCAL_STORAGE_KEY_AUTH) === 'true') return true;
    } catch (e) {}
    return Boolean(getCachedUserProfile()?.email);
  });

  // Custom Roles state - initialized with Super Admin, Branch Administrator, Admin & Finance Assistant, Team Lead, Advocate, Clerk
  const [roles, setRoles] = useState<CustomRole[]>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_STORAGE_KEY_ROLES);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const existingIds = new Set(parsed.map((r: CustomRole) => r.id));
          const mergedDefaults = parsed.map((r: CustomRole) => {
            const def = DEFAULT_ROLES.find((d) => d.id === r.id);
            if (!def) return r;
            const mergedPerms: RolePermissions = { ...def.permissions, ...(r.permissions || {}) };
            if (def.id === 'role-admin') {
              mergedPerms.canViewAllBranches = false;
              mergedPerms.canBulkImport = false;
              mergedPerms.canBulkExport = false;
              mergedPerms.canManageRoles = false;
              mergedPerms.canManageUsers = false;
              mergedPerms.canManageBranches = false;
              mergedPerms.canManageSettings = false;
              mergedPerms.can_import_mortgages = false;
              mergedPerms.canImportMortgages = false;
            }
            if (def.id === 'role-managing-partner' || def.id === 'role-partner') {
              mergedPerms.canDeleteCases = false;
              mergedPerms.canBulkImport = false;
              mergedPerms.canManageRoles = false;
              mergedPerms.canManageUsers = false;
              mergedPerms.canManageBranches = false;
              mergedPerms.canManageSettings = false;
              mergedPerms.can_import_mortgages = false;
              mergedPerms.canImportMortgages = false;
            }
            if (def.id === 'role-managing-partner') {
              mergedPerms.canViewAllBranches = true;
              mergedPerms.canCreateCases = false;
              mergedPerms.canEditCases = false;
              mergedPerms.canDeleteCases = false;
              mergedPerms.canBulkExport = true;
            }
            return {
              ...r,
              ...def,
              isSystem: true,
              permissions: mergedPerms,
            };
          });
          DEFAULT_ROLES.forEach((def) => {
            if (!existingIds.has(def.id)) {
              mergedDefaults.push(def);
            }
          });
          return mergedDefaults;
        }
      }
    } catch (e) {}
    return DEFAULT_ROLES;
  });

  // Helper to identify obsolete mock names if any
  const isDemoLawyerName = (name: string | undefined | null) => {
    if (!name) return false;
    const clean = String(name).trim().toLowerCase();
    return clean.includes('albert') && clean.includes('mukasa');
  };

  // Available Users state - clean firm users loaded from storage & Supabase
  const [availableUsers, setAvailableUsers] = useState<User[]>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_STORAGE_KEY_USERS);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const localDeleted = readDeletedUsersLocally();
          const deletedEmailSet = new Set(
            localDeleted.map((d) => String(d?.email || '').trim().toLowerCase()).filter(Boolean)
          );
          const deletedIdSet = new Set(
            localDeleted.map((d) => String(d?.id || '').trim()).filter(Boolean)
          );
          const validUsers = parsed
            .filter(
              (u: any) =>
                u &&
                u.id &&
                u.email &&
                !isDemoLawyerName(u.name) &&
                !isPlaceholderFirmStaffRecord(u) &&
                !isDeletedUserMatch(u, deletedEmailSet, deletedIdSet)
            )
            .map((u: any) => {
              const rMeta = resolveUserRoleMeta(
                u.role,
                u.roleId || u.role_id,
                Boolean(u.isSuperAdmin),
                u.email,
                u.roleTitle || u.role_title
              );
              return {
                ...u,
                role: (rMeta.isCustom ? u.role : rMeta.role) as any,
                roleId: u.roleId?.startsWith('role-custom-') ? u.roleId : rMeta.roleId,
                roleTitle: resolveRoleDisplayTitle(rMeta.role, u.roleTitle || u.role_title, rMeta.roleId),
                isSuperAdmin: rMeta.isCustom ? Boolean(u.isSuperAdmin) : rMeta.isSuperAdmin,
                isBranchAdmin: rMeta.isCustom ? Boolean(u.isBranchAdmin) : rMeta.isBranchAdmin,
              };
            });
          if (validUsers.length > 0) return validUsers;
        }
      }
    } catch (e) {}
    return INITIAL_USERS;
  });

  // Current logged in user - pre-warmed from localStorage or sessionStorage, then refreshed from profiles table
  const [currentUser, setCurrentUser] = useState<User>(() => {
    try {
      const cached = getCachedUserProfile();
      if (cached && cached.email) {
        const rMeta = resolveUserRoleMeta(
          cached.role,
          cached.roleId || (cached as any).role_id,
          Boolean(cached.isSuperAdmin),
          cached.email,
          cached.roleTitle || (cached as any).role_title
        );
        return {
          ...EMPTY_USER,
          ...cached,
          role: (rMeta.isCustom ? cached.role : rMeta.role) as any,
          roleId: cached.roleId?.startsWith('role-custom-') ? cached.roleId : rMeta.roleId,
          roleTitle: resolveRoleDisplayTitle(rMeta.role, cached.roleTitle, rMeta.roleId),
          isSuperAdmin: rMeta.isCustom ? Boolean(cached.isSuperAdmin) : rMeta.isSuperAdmin,
          isBranchAdmin: rMeta.isCustom ? Boolean(cached.isBranchAdmin) : rMeta.isBranchAdmin,
          branchId: cached.branchId || 'kla-hq',
          branchName: cached.branchName || 'Kampala Central (Head Office)',
        } as User;
      }
    } catch (e) {}
    return EMPTY_USER;
  });

  // Branches state - clean branches with 0 demo lawyers
  const [branches, setBranches] = useState<Branch[]>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_STORAGE_KEY_BRANCHES);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((b: Branch) => ({
            ...b,
            teamLead: isDemoLawyerName(b.teamLead) ? '' : b.teamLead,
            leadAdvocate: isDemoLawyerName(b.leadAdvocate || '') ? '' : b.leadAdvocate,
            officeAdmin: isDemoLawyerName(b.officeAdmin || '') ? '' : b.officeAdmin,
            clerk: isDemoLawyerName(b.clerk || '') ? '' : b.clerk,
            lawyersCount: 0,
            activeAdvocates: 0,
            caseCount: 0,
            staff: (b.staff || []).filter((s) => !isDemoLawyerName(s.name)),
          }));
        }
      }
    } catch (e) {}
    return INITIAL_BRANCHES;
  });

  // Dynamic System Settings & Intake Requirements (Super Admin)
  const [systemSettings, setSystemSettings] = useState<SystemSettings>(() => {
    try {
      const saved = localStorage.getItem('mk_advocates_system_settings_v2');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          return {
            ...DEFAULT_SYSTEM_SETTINGS,
            ...parsed,
            firm: { ...DEFAULT_SYSTEM_SETTINGS.firm, ...(parsed.firm || {}) },
            features: { ...DEFAULT_SYSTEM_SETTINGS.features, ...(parsed.features || {}) },
            intakeFields: { ...DEFAULT_SYSTEM_SETTINGS.intakeFields, ...(parsed.intakeFields || {}) },
            customFields: Array.isArray(parsed.customFields) ? parsed.customFields : [],
            courtList: Array.isArray(parsed.courtList) && parsed.courtList.length > 0 ? parsed.courtList : DEFAULT_SYSTEM_SETTINGS.courtList,
            practiceAreas: Array.isArray(parsed.practiceAreas) && parsed.practiceAreas.length > 0 ? parsed.practiceAreas : DEFAULT_SYSTEM_SETTINGS.practiceAreas,
            publicHolidays: Array.isArray(parsed.publicHolidays) ? parsed.publicHolidays : DEFAULT_UGANDA_HOLIDAYS,
            notificationRules: {
              ...DEFAULT_SYSTEM_SETTINGS.notificationRules,
              ...(parsed.notificationRules || {}),
            },
            requisitionSettings: {
              ...DEFAULT_REQUISITION_SETTINGS,
              ...(parsed.requisitionSettings || {}),
              standardItems: sanitizeRequisitionStandardItems(
                parsed.requisitionSettings?.standardItems
              ),
            },
          };
        }
      }
    } catch (e) {}
    return DEFAULT_SYSTEM_SETTINGS;
  });

  // Keep runtime holiday calculator synchronized with System Settings
  useEffect(() => {
    setConfiguredPublicHolidays(systemSettings.publicHolidays);
  }, [systemSettings.publicHolidays]);

  // Keep shared MK eRequisition Standard items synchronized across desktop & mobile
  useEffect(() => {
    setConfiguredRequisitionStandardItems(
      systemSettings.requisitionSettings?.standardItems ?? DEFAULT_REQUISITION_SETTINGS.standardItems
    );
  }, [systemSettings.requisitionSettings]);

  // Hydrate shared requisition form settings from server / PocketBase so desktop & mobile stay identical
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const pbReqSettings = await fetchRequisitionSettingsFromPocketBase();
        if (active && pbReqSettings) {
          setSystemSettings((prev) => {
            const next: SystemSettings = {
              ...prev,
              requisitionSettings: {
                ...DEFAULT_REQUISITION_SETTINGS,
                ...(prev.requisitionSettings || {}),
                ...pbReqSettings,
                standardItems: sanitizeRequisitionStandardItems(pbReqSettings.standardItems),
              },
            };
            try {
              localStorage.setItem('mk_advocates_system_settings_v2', JSON.stringify(next));
            } catch {}
            return next;
          });
          return;
        }
      } catch {
        // Fallback to central server /api/database
      }

      try {
        const res = await fetch('/api/database');
        if (!res.ok) return;
        const json = await res.json();
        const remoteSettings = json?.data?.systemSettings;
        if (!active || !remoteSettings || typeof remoteSettings !== 'object') return;
        const remoteReq = remoteSettings.requisitionSettings;
        if (remoteReq && Array.isArray(remoteReq.standardItems) && remoteReq.standardItems.length > 0) {
          setSystemSettings((prev) => {
            const prevTime = prev.lastUpdated ? new Date(prev.lastUpdated).getTime() : 0;
            const remoteTime = remoteSettings.lastUpdated ? new Date(remoteSettings.lastUpdated).getTime() : 0;
            if (remoteTime < prevTime) return prev;
            const next: SystemSettings = {
              ...prev,
              requisitionSettings: {
                ...DEFAULT_REQUISITION_SETTINGS,
                ...remoteReq,
                standardItems: sanitizeRequisitionStandardItems(remoteReq.standardItems),
              },
            };
            try {
              localStorage.setItem('mk_advocates_system_settings_v2', JSON.stringify(next));
            } catch {}
            return next;
          });
        }
      } catch {
        // offline mode / local storage cache active
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const [selectedBranchFilter, setSelectedBranchFilter] = useState<string>('all');
  const [selectedLawyerFilter, setSelectedLawyerFilterState] = useState<string>('all');
  const [selectedCaseStaffFilter, setSelectedCaseStaffFilterState] = useState<StaffCaseIdentity | null>(null);

  const setSelectedLawyerFilter = (lawyer: string) => {
    setSelectedLawyerFilterState(lawyer);
    if (!lawyer || lawyer === 'all') {
      setSelectedCaseStaffFilterState(null);
    } else {
      setSelectedCaseStaffFilterState((prev) =>
        prev && prev.name && prev.name.trim().toLowerCase() === lawyer.trim().toLowerCase()
          ? prev
          : null
      );
    }
  };

  const setSelectedCaseStaffFilter = (staff: StaffCaseIdentity | null) => {
    setSelectedCaseStaffFilterState(staff);
    setSelectedLawyerFilterState(staff?.name?.trim() || 'all');
  };
  const casesFetchInFlightRef = useRef<Promise<void> | null>(null);
  const pendingForceCasesRefreshRef = useRef<boolean>(false);
  const pendingCasesRefreshOptsRef = useRef<{ userOverride?: User; branchIdOverride?: string } | null>(null);
  const catalogueEmptyRetryDoneRef = useRef<boolean>(false);
  const lastCasesFetchAtRef = useRef<number>(0);
  const lastCasesScopeRef = useRef<string>('');
  const latestCasesContextRef = useRef({
    currentUser,
    selectedBranchFilter,
    branches,
    availableUsers,
  });
  latestCasesContextRef.current = {
    currentUser,
    selectedBranchFilter,
    branches,
    availableUsers,
  };
  const staffFetchInFlightRef = useRef<Promise<void> | null>(null);
  const hasReconciledStaffRef = useRef<boolean>(false);
  const initialRoute = React.useMemo(() => {
    if (typeof window === 'undefined') {
      return { tab: 'dashboard' as NavigationTab, staffKey: null as string | null, mortgageAction: 'workspace' as MortgageViewAction };
    }
    const p = window.location.pathname || '/';
    if (p.includes('update-password') || p.includes('reset-password')) {
      return { tab: 'dashboard' as NavigationTab, staffKey: null, mortgageAction: 'workspace' as MortgageViewAction };
    }
    return parsePathnameRoute(p);
  }, []);
  const [activeTab, setActiveTabState] = useState<NavigationTab>(initialRoute.tab);
  const [selectedStaffKey, setSelectedStaffKeyState] = useState<string | null>(initialRoute.staffKey);
  const [mortgageAction, setMortgageAction] = useState<MortgageViewAction>(initialRoute.mortgageAction);
  const [mortgageActionNonce, setMortgageActionNonce] = useState<number>(() =>
    initialRoute.mortgageAction !== 'workspace' ? 1 : 0
  );
  const [selectedMortgageBank, setSelectedMortgageBankState] = useState<string>('Centenary Bank');

  useEffect(() => {
    const effective = getEffectiveUser(currentUser);
    if (!hasEffectiveMortgageBankAccess(effective, selectedMortgageBank)) {
      setSelectedMortgageBankState(getEffectiveDefaultMortgageBankForUser(effective));
    }
  }, [currentUser, selectedMortgageBank]);

  useEffect(() => {
    if (!isAuthenticated) return;
    if (activeTab === 'mail' && !isStrictSuperAdmin(getEffectiveUser(currentUser))) {
      setActiveTabState('dashboard');
      if (typeof window !== 'undefined' && window.location.pathname.startsWith('/mail')) {
        try {
          window.history.replaceState({ tab: 'dashboard' }, '', '/dashboard');
        } catch {
          // ignore restricted history context
        }
      }
    }
  }, [activeTab, currentUser, isAuthenticated]);
  const [staffDiaryEntries, setStaffDiaryEntries] = useState<StaffDiaryEntry[]>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_STORAGE_KEY_STAFF_DIARY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });
  const [searchQuery, setSearchQuery] = useState<string>('');

  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY_STAFF_DIARY, JSON.stringify(staffDiaryEntries));
    } catch {
      // ignore storage errors
    }
  }, [staffDiaryEntries]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      const parsed = parsePathnameRoute(window.location.pathname);
      setActiveTabState(parsed.tab);
      setSelectedStaffKeyState(parsed.staffKey);
      setMortgageAction(parsed.mortgageAction);
      if (parsed.mortgageAction !== 'workspace') {
        setMortgageActionNonce((n) => n + 1);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const pushHistoryPath = (
    tab: NavigationTab,
    options?: { staffKey?: string | null; mortgageAction?: MortgageViewAction }
  ) => {
    if (typeof window === 'undefined') return;
    const targetPath = getRoutePathForTab(tab, options);
    const currentPath = window.location.pathname || '/';
    if (currentPath !== targetPath && !currentPath.includes('update-password') && !currentPath.includes('reset-password')) {
      try {
        window.history.pushState({ tab, ...options }, '', targetPath);
      } catch {
        // ignore history error in restricted contexts
      }
    }
  };

  const navigateToRoute = (
    tab: NavigationTab,
    options?: {
      staffKey?: string | null;
      mortgageAction?: MortgageViewAction;
      branchId?: string;
      staffFilter?: StaffCaseIdentity | null;
      pushUrl?: boolean;
    }
  ) => {
    const safeTab: NavigationTab =
      tab === 'mail' && !isStrictSuperAdmin(getEffectiveUser(currentUser))
        ? 'dashboard'
        : tab;

    if (options?.branchId !== undefined) {
      setSelectedBranchFilter(options.branchId);
    }
    if (options?.staffFilter !== undefined) {
      setSelectedCaseStaffFilter(options.staffFilter);
      if (options.staffFilter) {
        setSearchQuery('');
      }
    }
    if (safeTab === 'legal_team') {
      const nextStaff = options?.staffKey !== undefined ? options.staffKey : null;
      setSelectedStaffKeyState(nextStaff);
    } else if (options?.staffKey !== undefined) {
      setSelectedStaffKeyState(options.staffKey);
    }

    const nextMortgageAction = options?.mortgageAction || 'workspace';
    if (safeTab === 'mortgages') {
      setMortgageAction(nextMortgageAction);
      setMortgageActionNonce((n) => n + 1);
    }

    setActiveTabState(safeTab);
    if (options?.pushUrl !== false) {
      pushHistoryPath(safeTab, {
        staffKey: safeTab === 'legal_team' ? (options?.staffKey !== undefined ? options.staffKey : null) : undefined,
        mortgageAction: safeTab === 'mortgages' ? nextMortgageAction : undefined,
      });
    }
  };

  const setActiveTab = (tab: NavigationTab) => {
    navigateToRoute(tab, {
      staffKey: tab === 'legal_team' ? selectedStaffKey : undefined,
      mortgageAction: tab === 'mortgages' ? 'workspace' : undefined,
    });
  };

  const triggerMortgageAction = (action: MortgageViewAction) => {
    navigateToRoute('mortgages', { mortgageAction: action });
  };

  const setSelectedMortgageBank = (bank: string) => {
    const effective = getEffectiveUser(currentUser);
    const clean = String(bank || '').trim();
    const resolved =
      clean && hasEffectiveMortgageBankAccess(effective, clean)
        ? clean
        : getEffectiveDefaultMortgageBankForUser(effective);
    setSelectedMortgageBankState(resolved);
  };

  const openMortgageBank = (bank: string, action: MortgageViewAction = 'workspace') => {
    const effective = getEffectiveUser(currentUser);
    const cleanBank = String(bank || '').trim();
    const resolvedBank =
      cleanBank && hasEffectiveMortgageBankAccess(effective, cleanBank)
        ? cleanBank
        : getEffectiveDefaultMortgageBankForUser(effective);
    setSelectedMortgageBankState(resolvedBank);
    navigateToRoute('mortgages', { mortgageAction: action });
  };

  const setSelectedStaffKey = (staffKey: string | null, pushUrl = true) => {
    setSelectedStaffKeyState(staffKey);
    setActiveTabState('legal_team');
    if (pushUrl) {
      pushHistoryPath('legal_team', { staffKey });
    }
  };

  const addStaffDiaryEntry = (entry: Omit<StaffDiaryEntry, 'id' | 'createdAt'>): StaffDiaryEntry => {
    const newEntry: StaffDiaryEntry = {
      ...entry,
      id: `sdiary-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      completed: entry.completed ?? false,
    };
    setStaffDiaryEntries((prev) => [newEntry, ...prev]);
    return newEntry;
  };

  const updateStaffDiaryEntry = (id: string, updates: Partial<StaffDiaryEntry>) => {
    setStaffDiaryEntries((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, ...updates, updatedAt: new Date().toISOString() } : item
      )
    );
  };

  const deleteStaffDiaryEntry = (id: string) => {
    setStaffDiaryEntries((prev) => prev.filter((item) => item.id !== id));
  };

  const toggleStaffDiaryComplete = (id: string) => {
    setStaffDiaryEntries((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, completed: !item.completed, updatedAt: new Date().toISOString() }
          : item
      )
    );
  };

  // Effective role permissions calculation based on current user
  const userPermissions: RolePermissions = useMemo(() => {
    const strictSuper = isStrictSuperAdmin(currentUser);
    const cleanEmail = String(currentUser?.email || '').trim().toLowerCase();
    const explicitUserMortgageImport = Boolean(
      currentUser?.can_import_mortgages ||
      currentUser?.canImportMortgages ||
      cleanEmail === 'phionaadoch@mkadvocates.ug'
    );
    const applyFirmAdminKampalaCaseAccess = (perms: RolePermissions): RolePermissions => {
      if (!isKampalaCaseEditAdminUser(currentUser)) return perms;
      return {
        ...perms,
        canViewAllBranches: true,
        canEditCases: true,
      };
    };

    // 1. Technical Super Admin (IT Coordinator) vs Executive Partner (Managing Partner / Partner)
    if (isUserAdmin(currentUser)) {
      const isMp = isManagingPartnerUser(currentUser);
      const canImportMortgagesFlag = strictSuper || explicitUserMortgageImport;
      return applyFirmAdminKampalaCaseAccess({
        canViewAllBranches: true,
        canCreateCases: !isMp,
        canEditCases: !isMp,
        canDeleteCases: strictSuper, // Strictly Super Admin
        canBulkImport: strictSuper, // Strictly Super Admin
        canBulkExport: true,
        canPrintCauseList: true,
        canScheduleHearings: !isMp,
        canRecordOutcomes: !isMp,
        canLogFileMovement: !isMp,
        canManageDocuments: true,
        canViewFinancials: true,
        canManageRoles: strictSuper, // Strictly Super Admin
        canManageUsers: strictSuper, // Strictly Super Admin
        canManageBranches: strictSuper, // Strictly Super Admin
        canManageSettings: strictSuper, // Strictly Super Admin
        can_import_mortgages: canImportMortgagesFlag,
        canImportMortgages: canImportMortgagesFlag,
      });
    }

    // 2. Custom Roles created by Super Admin (strictly non-Super-Admin)
    const matchedCustomRole = roles.find(
      (r) => r.id === currentUser.roleId && !r.isSystem && !r.isSuperAdmin
    );
    if (matchedCustomRole) {
      const canImportMortgagesFlag = Boolean(
        matchedCustomRole.permissions?.can_import_mortgages ||
        matchedCustomRole.permissions?.canImportMortgages ||
        explicitUserMortgageImport
      );
      return applyFirmAdminKampalaCaseAccess({
        ...matchedCustomRole.permissions,
        canBulkImport: false,
        canBulkExport: false,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
        canManageSettings: false,
        can_import_mortgages: canImportMortgagesFlag,
        canImportMortgages: canImportMortgagesFlag,
      });
    }

    // 3. Admin & Finance Assistant -> View-all across branches; Add/Edit/Delete strictly limited to their assigned branch
    if (isAdminFinanceAssistant(currentUser)) {
      return applyFirmAdminKampalaCaseAccess({
        canViewAllBranches: true,
        canCreateCases: true,
        canEditCases: true,
        canDeleteCases: true,
        canBulkImport: false,
        canBulkExport: false,
        canPrintCauseList: false,
        canScheduleHearings: true,
        canRecordOutcomes: true,
        canLogFileMovement: true,
        canManageDocuments: true,
        canViewFinancials: true,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
        canManageSettings: false,
        can_import_mortgages: explicitUserMortgageImport,
        canImportMortgages: explicitUserMortgageImport,
      });
    }

    // 3b. Finance Assistant -> Firm-wide financial reporting & requisition approvals across all offices; no case detail/modification access
    if (isFinanceAssistant(currentUser)) {
      return applyFirmAdminKampalaCaseAccess({
        canViewAllBranches: true,
        canCreateCases: false,
        canEditCases: false,
        canDeleteCases: false,
        canBulkImport: false,
        canBulkExport: false,
        canPrintCauseList: false,
        canScheduleHearings: false,
        canRecordOutcomes: false,
        canLogFileMovement: false,
        canManageDocuments: false,
        canViewFinancials: true,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
        canManageSettings: false,
        can_import_mortgages: explicitUserMortgageImport,
        canImportMortgages: explicitUserMortgageImport,
      });
    }

    // 4. Litigation Lawyers (Advocates, Regional Team Leads) -> Global read/litigation access across branches, no Admin panels
    if (isUserLawyer(currentUser)) {
      return applyFirmAdminKampalaCaseAccess({
        canViewAllBranches: true,
        canCreateCases: true,
        canEditCases: true,
        canDeleteCases: true,
        canBulkImport: false,
        canBulkExport: false,
        canPrintCauseList: true,
        canScheduleHearings: true,
        canRecordOutcomes: true,
        canLogFileMovement: true,
        canManageDocuments: true,
        canViewFinancials: true,
        canManageRoles: false,
        canManageUsers: false,
        canManageBranches: false,
        canManageSettings: false,
        can_import_mortgages: explicitUserMortgageImport,
        canImportMortgages: explicitUserMortgageImport,
      });
    }

    // 5. Branch Staff (Branch Administrators and Court Registry Clerks)
    // -> Strictly isolated to their assigned branch; NO Super Admin or crucial system module access
    return applyFirmAdminKampalaCaseAccess({
      canViewAllBranches: false,
      canCreateCases: true,
      canEditCases: true,
      canDeleteCases: true,
      canBulkImport: false,
      canBulkExport: false,
      canPrintCauseList: true,
      canScheduleHearings: true,
      canRecordOutcomes: true,
      canLogFileMovement: true,
      canManageDocuments: true,
      canViewFinancials: false,
      canManageRoles: false,
      canManageUsers: false,
      canManageBranches: false,
      canManageSettings: false,
      can_import_mortgages: explicitUserMortgageImport,
      canImportMortgages: explicitUserMortgageImport,
    });
  }, [currentUser, roles]);

  // Pass authenticated user and profile info back up to the main app state
  const handleLoginSuccess = ({ user, profile }: { user: any; profile: any }): User => {
    const email = (user?.email || profile?.email || '').trim().toLowerCase();
    const fullName = profile?.full_name || profile?.name || user?.user_metadata?.full_name || email.split('@')[0] || 'User';
    const roleMeta = resolveUserRoleMeta(
      profile?.role || user?.user_metadata?.role,
      profile?.role_id || profile?.roleId || user?.user_metadata?.role_id,
      Boolean(profile?.is_super_admin ?? profile?.isSuperAdmin ?? user?.user_metadata?.is_super_admin),
      email,
      profile?.role_title || profile?.roleTitle || user?.user_metadata?.role_title
    );
    const branchMeta = resolveBranchMeta(
      profile?.branch_id || profile?.branchId || user?.user_metadata?.branch_id,
      profile?.branch_name || profile?.branchName || profile?.branch || user?.user_metadata?.branch_name || user?.user_metadata?.branch
    );

    const mustChangePassword = Boolean(
      profile?.must_change_password ??
      profile?.mustChangePassword ??
      user?.mustChangePassword ??
      user?.user_metadata?.must_change_password ??
      false
    );

    const canImportMortgagesFlag = Boolean(
      roleMeta.isSuperAdmin ||
      email === 'phionaadoch@mkadvocates.ug' ||
      profile?.can_import_mortgages ||
      profile?.canImportMortgages ||
      user?.can_import_mortgages ||
      user?.canImportMortgages ||
      user?.user_metadata?.can_import_mortgages
    );

    const hasUserAccountFlag =
      profile?.has_user_account !== undefined
        ? Boolean(profile.has_user_account)
        : profile?.hasUserAccount !== undefined
        ? Boolean(profile.hasUserAccount)
        : user?.has_user_account !== undefined
        ? Boolean(user.has_user_account)
        : user?.hasUserAccount !== undefined
        ? Boolean(user.hasUserAccount)
        : true;
    const isSystemUserFlag =
      profile?.is_system_user !== undefined
        ? Boolean(profile.is_system_user)
        : profile?.isSystemUser !== undefined
        ? Boolean(profile.isSystemUser)
        : user?.is_system_user !== undefined
        ? Boolean(user.is_system_user)
        : user?.isSystemUser !== undefined
        ? Boolean(user.isSystemUser)
        : hasUserAccountFlag;
    const rawIsLevel1ApproverFlag = Boolean(
      profile?.is_level1_approver ??
        profile?.isLevel1Approver ??
        user?.is_level1_approver ??
        user?.isLevel1Approver
    );
    const rawIsLevel2ApproverFlag = Boolean(
      profile?.is_level2_approver ??
        profile?.isLevel2Approver ??
        user?.is_level2_approver ??
        user?.isLevel2Approver
    );
    const rawIsFinalApproverFlag = Boolean(
      profile?.is_final_approver ??
        profile?.isFinalApprover ??
        user?.is_final_approver ??
        user?.isFinalApprover
    );
    const explicitCanApproveFlag: boolean | undefined =
      typeof profile?.can_approve_leave === 'boolean'
        ? profile.can_approve_leave
        : typeof profile?.canApproveLeave === 'boolean'
        ? profile.canApproveLeave
        : typeof user?.can_approve_leave === 'boolean'
        ? user.can_approve_leave
        : typeof user?.canApproveLeave === 'boolean'
        ? user.canApproveLeave
        : undefined;
    const canApproveLeaveFlag =
      explicitCanApproveFlag !== undefined
        ? explicitCanApproveFlag
        : Boolean(rawIsLevel1ApproverFlag || rawIsLevel2ApproverFlag || rawIsFinalApproverFlag);
    const hydrateAllFromCanFlag =
      explicitCanApproveFlag === true &&
      !rawIsLevel1ApproverFlag &&
      !rawIsLevel2ApproverFlag &&
      !rawIsFinalApproverFlag;
    const isLevel1ApproverFlag =
      explicitCanApproveFlag === false ? false : hydrateAllFromCanFlag ? true : rawIsLevel1ApproverFlag;
    const isLevel2ApproverFlag =
      explicitCanApproveFlag === false ? false : hydrateAllFromCanFlag ? true : rawIsLevel2ApproverFlag;
    const isFinalApproverFlag =
      explicitCanApproveFlag === false ? false : hydrateAllFromCanFlag ? true : rawIsFinalApproverFlag;

    const loggedInUser: User = {
      id: user?.id || String(profile?.id || 'user-auth'),
      email,
      name: fullName,
      role: roleMeta.role as any,
      roleId: roleMeta.roleId,
      role_id: roleMeta.roleId,
      roleTitle: resolveRoleDisplayTitle(
        roleMeta.role,
        profile?.role_title || profile?.roleTitle,
        roleMeta.roleId
      ),
      branchId: branchMeta.id,
      branch_id: branchMeta.id,
      branchName: branchMeta.name,
      branch_name: branchMeta.name,
      isSuperAdmin: roleMeta.isSuperAdmin,
      isBranchAdmin: roleMeta.isBranchAdmin,
      can_import_mortgages: canImportMortgagesFlag,
      canImportMortgages: canImportMortgagesFlag,
      mustChangePassword,
      advocateRollNo: profile?.advocate_roll_no || profile?.advocateRollNo || undefined,
      hasUserAccount: hasUserAccountFlag,
      has_user_account: hasUserAccountFlag,
      isSystemUser: isSystemUserFlag,
      is_system_user: isSystemUserFlag,
      canApproveLeave: canApproveLeaveFlag,
      can_approve_leave: canApproveLeaveFlag,
      isLevel1Approver: isLevel1ApproverFlag,
      is_level1_approver: isLevel1ApproverFlag,
      isLevel2Approver: isLevel2ApproverFlag,
      is_level2_approver: isLevel2ApproverFlag,
      isFinalApprover: isFinalApproverFlag,
      is_final_approver: isFinalApproverFlag,
    };

    invalidatePbCache();
    setCurrentUser(loggedInUser);
    setIsAuthenticated(true);

    const currentPath =
      typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') : '';
    const stayOnMyWorkspace = currentPath === '/my-workspace';
    const isFirmWideFinanceAdmin =
      isAdminFinanceAssistant(loggedInUser) || isFinanceAssistant(loggedInUser);
    const nextTab = stayOnMyWorkspace
      ? 'my_workspace'
      : !loggedInUser.mustChangePassword && isFirmWideFinanceAdmin
      ? 'hr'
      : 'dashboard';
    const nextPath =
      nextTab === 'my_workspace' ? '/my-workspace' : nextTab === 'hr' ? '/hr' : '/dashboard';

    // Redirect immediately to workspace/dashboard/hr and apply branch viewing scope
    setActiveTab(nextTab);
    if (canUserViewAllBranches(loggedInUser)) {
      setSelectedBranchFilter('all');
    } else {
      setSelectedBranchFilter(branchMeta.id);
    }

    try {
      if (typeof window !== 'undefined' && window.history && window.history.pushState) {
        window.history.pushState(null, '', nextPath);
      }
    } catch (e) {}

    cacheUserProfile(loggedInUser);

    if (isSupabaseConfigured) {
      ensureAuthUserProfileBranch(branchMeta.id, branchMeta.name).catch(() => {});
    }

    void recordCurrentUserSession(loggedInUser, { force: true });

    return loggedInUser;
  };

  // Login action: authenticates directly against PocketBase `users` collection with server proxy fallback
  const login = async (identifier: string, pass: string): Promise<{ success: boolean; error?: string; requirePasswordChange?: boolean; user?: User }> => {
    const rawIdentifier = identifier.trim();
    const cleanEmail = rawIdentifier.toLowerCase();
    const cleanPass = pass.trim();

    if (!cleanEmail || !pass) {
      return { success: false, error: 'Please enter both your email address and password.' };
    }

    try {
      pb.authStore.clear();
      let authData: any = null;
      let directErr: any = null;

      const emailCandidates = Array.from(new Set([cleanEmail, rawIdentifier].filter(Boolean)));
      const passCandidates = Array.from(new Set([pass, cleanPass].filter(Boolean)));

      outerLoop: for (const candidateEmail of emailCandidates) {
        for (const candidatePass of passCandidates) {
          try {
            authData = await pb.collection('users').authWithPassword(candidateEmail, candidatePass);
            if (authData?.record) {
              directErr = null;
              break outerLoop;
            }
          } catch (attemptErr: any) {
            if (!directErr) {
              directErr = attemptErr;
            }
            const attemptStatus = Number(attemptErr?.status ?? attemptErr?.response?.code ?? 0);
            if (attemptStatus === 0) {
              break outerLoop;
            }
          }
        }
      }

      // If direct browser PocketBase auth did not succeed (e.g., network/CORS status 0, or HTTP 400 when account/password was provisioned or reset via server store), fall back to same-origin /api/auth/login
      if (!authData && directErr) {
        try {
          const proxyRes = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: rawIdentifier, password: pass }),
          });
          const proxyJson = await proxyRes.json().catch(() => null);
          if (proxyRes.ok && proxyJson?.success && (proxyJson.record || proxyJson.profile || proxyJson.user)) {
            const pbRecord = proxyJson.record || proxyJson.profile || proxyJson.user;
            if (proxyJson.token) {
              pb.authStore.save(String(proxyJson.token), pbRecord);
            }
            authData = { token: proxyJson.token, record: pbRecord };
          } else if (proxyRes.status === 403 && proxyJson?.error) {
            return {
              success: false,
              error: String(proxyJson.error),
            };
          } else if (Number(directErr?.status ?? directErr?.response?.code ?? 0) === 0 && proxyJson?.error) {
            return {
              success: false,
              error: String(proxyJson.error),
            };
          }
        } catch (proxyErr: any) {
          console.warn('[Auth Proxy Fallback Error]:', proxyErr);
        }
        if (!authData) {
          throw directErr;
        }
      }

      const record: any = authData?.record;

      if (!record) {
        return {
          success: false,
          error: 'Authentication succeeded but no user record was returned.',
        };
      }

      if (Boolean(record.is_suspended ?? record.isSuspended)) {
        pb.authStore.clear();
        clearCachedUserProfile();
        return {
          success: false,
          error: `This account is SUSPENDED: ${record.suspended_reason || record.suspendedReason || 'Access restricted by Super Admin. Please contact Managing Partner.'}`,
        };
      }

      const loggedInUser = handleLoginSuccess({
        user: record,
        profile: record,
      });

      return {
        success: true,
        user: loggedInUser,
        requirePasswordChange: Boolean(loggedInUser.mustChangePassword),
      };
    } catch (err: any) {
      console.warn('[Auth Login Notice]:', err);
      return {
        success: false,
        error: formatPocketBaseError(err, 'Invalid email or password.'),
      };
    }
  };

  const logout = () => {
    setIsAuthenticated(false);
    setCurrentUser(EMPTY_USER);
    setActiveTab('dashboard');
    setSelectedBranchFilter('all');
    try {
      pb.authStore.clear();
      clearCachedUserProfile();
    } catch (e) {}
  };
  
  // Helper to detect and filter out any demo mock cases
  const isDemoCaseRecord = (c: any) => {
    if (!c) return true;
    const id = String(c.id || '');
    if (
      id === 'case-kla-01' ||
      id === 'case-kla-02' ||
      id === 'case-kla-03' ||
      id === 'case-kla-04' ||
      id.startsWith('case-demo') ||
      id.startsWith('case-0') ||
      id === 'case-kla-0726'
    ) {
      return true;
    }
    const suit = String(c.suitNumber || c.case_number || '').trim();
    if (
      suit === 'HCT-00-CC-CS-0726-2026' ||
      suit === 'HCT-00-CC-CS-0248-2026' ||
      suit === 'HCT-00-CC-CS-0248-2024'
    ) {
      return true;
    }
    const title = String(c.title || '');
    if (
      title.includes('Diamond Trust Bank') ||
      title.includes('Nansana Municipality') ||
      title.includes('Victoria Lake Minerals') ||
      title.includes('Kampala Commercial Properties') ||
      title.includes('Toro Kingdom') ||
      title.includes('Ankole Tea') ||
      title.includes('Acholi Grain') ||
      title.includes('Rwenzori Tea') ||
      title.includes('Mbarara Municipal') ||
      title.includes('Bunyoro-Kitara') ||
      title.includes('Buddu Coffee') ||
      title.includes('Busoga Commercial') ||
      title.includes('Matter of Commercial Recovery & Enforcement')
    ) {
      return true;
    }
    return false;
  };

  const isDemoHearingRecord = (h: any) => {
    if (!h) return true;
    const id = String(h.id || '');
    const caseId = String(h.caseId || '');
    const title = String(h.caseTitle || '');
    if (
      id.startsWith('hear-kla') ||
      id.startsWith('hear-0') ||
      caseId.startsWith('case-kla-0') ||
      caseId.startsWith('case-0') ||
      title.includes('Diamond Trust') ||
      title.includes('Victoria Lake') ||
      title.includes('Nansana') ||
      title.includes('Stanbic Bank')
    ) {
      return true;
    }
    return false;
  };

  const isDemoDocumentRecord = (d: any) => {
    if (!d) return true;
    const id = String(d.id || '');
    const caseId = String(d.caseId || '');
    if (
      id.startsWith('doc-kla') ||
      id.startsWith('doc-0') ||
      caseId.startsWith('case-kla-0') ||
      caseId.startsWith('case-0')
    ) {
      return true;
    }
    return false;
  };

  // Cases state - loaded from localStorage cache for instant persistence, then synced with live Supabase
  const [cases, setCases] = useState<CaseItem[]>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_STORAGE_KEY_CASES);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {}
    return [];
  });

  // Mirror non-empty cases state into localStorage asynchronously so initial paint is never blocked
  const isFirstCasesEffectRef = useRef(true);
  useEffect(() => {
    if (isFirstCasesEffectRef.current) {
      isFirstCasesEffectRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(cases));
      } catch (e) {}
    }, 0);
    return () => window.clearTimeout(timer);
  }, [cases]);

  // Hearings state - clean court appearances with 0 demo hearings
  const [hearings, setHearings] = useState<CourtHearing[]>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_STORAGE_KEY_HEARINGS);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const userHearings = parsed.filter((h: any) => !isDemoHearingRecord(h));
          if (userHearings.length > 0) return userHearings;
        }
      }
    } catch (e) {}
    return [];
  });

  // Documents state - clean pleadings repository with 0 demo documents
  const [documents, setDocuments] = useState<PleadingDocument[]>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_STORAGE_KEY_DOCS);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const userDocs = parsed.filter((d: any) => !isDemoDocumentRecord(d));
          if (userDocs.length > 0) return userDocs;
        }
      }
    } catch (e) {}
    return [];
  });

  // Central Server API & Multi-Computer Sync state
  const [isServerConnected, setIsServerConnected] = useState<boolean>(true);
  const [isCpanelMigrationModalOpen, setIsCpanelMigrationModalOpen] = useState<boolean>(false);

  // Dedicated Initial Session & PocketBase User Loader:
  useEffect(() => {
    let isMounted = true;

    async function syncActiveUserProfileFromDb() {
      try {
        // Attempt token refresh if a PB token is stored even when isValid is false (e.g. mobile tab resume)
        if ((!pb.authStore.isValid || !pb.authStore.record) && pb.authStore.token) {
          try {
            await pb.collection('users').authRefresh();
          } catch (preRefreshErr: any) {
            const preStatus = Number(preRefreshErr?.status ?? preRefreshErr?.response?.code ?? 0);
            if (preStatus === 401 || preStatus === 403 || preStatus === 404) {
              pb.authStore.clear();
            }
          }
        }

        if (!pb.authStore.isValid || !pb.authStore.record) {
          const cachedProfile = getCachedUserProfile();
          if (
            cachedProfile &&
            cachedProfile.email &&
            !Boolean((cachedProfile as any).is_suspended ?? (cachedProfile as any).isSuspended)
          ) {
            const mappedCached = mapRowToUser(cachedProfile);
            const cachedScopeBranch = canUserViewAllBranches(mappedCached)
              ? latestCasesContextRef.current.selectedBranchFilter || 'all'
              : mappedCached.branchId;
            if (isMounted) {
              setCurrentUser(mappedCached);
              setIsAuthenticated(true);
              if (!canUserViewAllBranches(mappedCached)) {
                setSelectedBranchFilter(mappedCached.branchId);
              }
            }
            void refreshStaffFromSupabase(true);
            void fetchFreshDataFromSupabase({
              forceRefresh: true,
              userOverride: mappedCached,
              branchIdOverride: cachedScopeBranch,
            });
            return;
          }
          clearCachedUserProfile();
          if (isMounted) {
            setIsAuthenticated(false);
            setCurrentUser(EMPTY_USER);
          }
          return;
        }

        let authRecord: any = pb.authStore.record;
        try {
          const refreshed = await pb.collection('users').authRefresh();
          if (refreshed?.record) {
            authRecord = refreshed.record;
          }
        } catch (refreshErr: any) {
          const status = Number(refreshErr?.status ?? refreshErr?.response?.code ?? 0);
          if (status === 401 || status === 403 || status === 404) {
            pb.authStore.clear();
            clearCachedUserProfile();
            if (isMounted) {
              setIsAuthenticated(false);
              setCurrentUser(EMPTY_USER);
            }
            return;
          }
        }

        if (!isMounted || !authRecord) return;

        if (Boolean(authRecord.is_suspended ?? authRecord.isSuspended)) {
          pb.authStore.clear();
          clearCachedUserProfile();
          if (isMounted) {
            setIsAuthenticated(false);
            setCurrentUser(EMPTY_USER);
          }
          return;
        }

        const mapped = mapRowToUser(authRecord);
        const refreshedScopeBranch = canUserViewAllBranches(mapped)
          ? latestCasesContextRef.current.selectedBranchFilter || 'all'
          : mapped.branchId;
        setCurrentUser(mapped);
        setIsAuthenticated(true);
        cacheUserProfile(mapped);

        if (!canUserViewAllBranches(mapped)) {
          setSelectedBranchFilter(mapped.branchId);
        }

        // Fetch fresh staff & cases from shared backend on sign-in / mobile session restore
        void refreshStaffFromSupabase(true);
        void fetchFreshDataFromSupabase({
          forceRefresh: true,
          userOverride: mapped,
          branchIdOverride: refreshedScopeBranch,
        });
      } catch (err) {
        console.warn('PocketBase profile initialization error:', err);
      }
    }

    syncActiveUserProfileFromDb();

    return () => {
      isMounted = false;
    };
  }, []);

  // Helper to merge freshly fetched staff; prunes missing cached users when PocketBase list is authoritative,
  // and always removes explicitly deleted users passed via deletedEmails/deletedIds.
  const mergeStaffDirectory = (
    prev: User[],
    liveStaff: User[],
    options?: { pruneMissing?: boolean; deletedEmails?: string[]; deletedIds?: string[] }
  ): User[] => {
    const pruneMissing = Boolean(options?.pruneMissing);
    const localDeleted = readDeletedUsersLocally();
    const deletedEmailSet = new Set(
      [
        ...(options?.deletedEmails || []),
        ...localDeleted.map((d) => d?.email || ''),
      ]
        .map((e) => String(e || '').trim().toLowerCase())
        .filter((e) => e && e !== 'infosightug@gmail.com')
    );
    const deletedIdSet = new Set(
      [
        ...(options?.deletedIds || []),
        ...localDeleted.map((d) => d?.id || ''),
      ]
        .map((id) => String(id || '').trim())
        .filter((id) => id && id !== 'user-admin')
    );
    const isExplicitlyDeleted = (u: User | null | undefined): boolean => {
      if (!u) return false;
      const em = String(u.email || '').trim().toLowerCase();
      if (em === 'infosightug@gmail.com') return false;
      if (em && deletedEmailSet.has(em)) return true;
      const ids = [u.id, u.userId, u.user_id, u.employeeId, u.employee_id]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      if (ids.includes('user-admin')) return false;
      return ids.some((id) => deletedIdSet.has(id));
    };

    const cleanLive = liveStaff.filter(
      (u) =>
        u &&
        (u.email || u.id) &&
        !isDemoLawyerName(u.name) &&
        !isPlaceholderFirmStaffRecord(u) &&
        !isExplicitlyDeleted(u)
    );
    const cleanPrev = prev.filter(
      (p) =>
        p &&
        (p.email || p.id) &&
        !isDemoLawyerName(p.name) &&
        !isPlaceholderFirmStaffRecord(p) &&
        !isExplicitlyDeleted(p)
    );
    if (cleanLive.length === 0) {
      return pruneMissing ? [] : cleanPrev;
    }

    const matchesSameStaff = (a: User, b: User): boolean => {
      const aEm = String(a?.email || '').trim().toLowerCase();
      const bEm = String(b?.email || '').trim().toLowerCase();
      if (aEm && bEm && aEm === bEm) return true;
      const aIds = [a?.id, a?.userId, (a as any)?.user_id, a?.employeeId, (a as any)?.employee_id]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      const bIds = new Set(
        [b?.id, b?.userId, (b as any)?.user_id, b?.employeeId, (b as any)?.employee_id]
          .map((v) => String(v || '').trim())
          .filter(Boolean)
      );
      return aIds.some((id) => bIds.has(id));
    };

    const dedupeUsers = (list: User[]): User[] => {
      const out: User[] = [];
      list.forEach((item) => {
        const idx = out.findIndex((existing) => matchesSameStaff(existing, item));
        if (idx >= 0) {
          const prevItem = out[idx];
          out[idx] = {
            ...prevItem,
            ...item,
            id: item.userId || prevItem.userId || item.id || prevItem.id,
            userId: item.userId || prevItem.userId,
            employeeId: item.employeeId || prevItem.employeeId,
            employee_id: item.employee_id || prevItem.employee_id || item.employeeId || prevItem.employeeId,
          };
        } else {
          out.push(item);
        }
      });
      return out;
    };

    const dedupedPrev = dedupeUsers(cleanPrev);
    const dedupedLive = dedupeUsers(cleanLive);

    const findExistingInPrev = (u: User) =>
      dedupedPrev.find((p) => matchesSameStaff(p, u));

    const enrichWithSavedPasswords = (u: User) => {
      const existing = findExistingInPrev(u);
      if (existing && !u.password && (existing.password || existing.temporaryPassword)) {
        return {
          ...u,
          password: existing.password || existing.temporaryPassword,
          temporaryPassword: existing.temporaryPassword,
        };
      }
      return u;
    };

    const mergeRecordWithOptimisticGuard = (
      existingItem: (User & { updatedAt?: string }) | undefined,
      enriched: User
    ): User => {
      if (!existingItem) return enriched;
      const existingUpdatedMs = Date.parse(String(existingItem?.updatedAt || '')) || 0;
      const incomingUpdatedMs = Date.parse(String((enriched as any)?.updatedAt || '')) || 0;
      const isRecentOptimisticEdit =
        existingUpdatedMs > 0 &&
        Date.now() - existingUpdatedMs < 15000 &&
        (incomingUpdatedMs === 0 || incomingUpdatedMs < existingUpdatedMs);

      return isRecentOptimisticEdit
        ? {
            ...enriched,
            role: existingItem.role,
            roleId: existingItem.roleId,
            role_id: existingItem.role_id || existingItem.roleId,
            roleTitle: existingItem.roleTitle,
            role_title: (existingItem as any).role_title || existingItem.roleTitle,
            jobTitle: existingItem.jobTitle,
            job_title: existingItem.job_title,
            employeeId: existingItem.employeeId,
            employee_id: existingItem.employee_id,
            dateOfBirth: existingItem.dateOfBirth,
            date_of_birth: existingItem.date_of_birth,
            isSuperAdmin: existingItem.isSuperAdmin,
            isBranchAdmin: existingItem.isBranchAdmin,
            branchId: existingItem.branchId,
            branch_id: existingItem.branch_id,
            branchName: existingItem.branchName,
            branch: existingItem.branch,
            isSuspended: existingItem.isSuspended,
            suspendedReason: existingItem.suspendedReason,
            canApproveLeave: existingItem.canApproveLeave,
            can_approve_leave: existingItem.can_approve_leave,
            isLevel1Approver: existingItem.isLevel1Approver,
            is_level1_approver: existingItem.is_level1_approver,
            isLevel2Approver: existingItem.isLevel2Approver,
            is_level2_approver: existingItem.is_level2_approver,
            isFinalApprover: existingItem.isFinalApprover,
            is_final_approver: existingItem.is_final_approver,
            updatedAt: existingItem.updatedAt,
          } as User & { updatedAt?: string }
        : { ...existingItem, ...enriched };
    };

    if (pruneMissing) {
      return dedupedLive.map((fresh) => {
        const existingItem = findExistingInPrev(fresh) as (User & { updatedAt?: string }) | undefined;
        const enriched = enrichWithSavedPasswords(fresh);
        return mergeRecordWithOptimisticGuard(existingItem, enriched);
      });
    }

    // When listRule restricts visibility to self, merge live records into dedupedPrev without dropping other cached staff
    const next = [...dedupedPrev];
    dedupedLive.forEach((fresh) => {
      const enriched = enrichWithSavedPasswords(fresh);
      const idx = next.findIndex((p) => matchesSameStaff(p, enriched));
      if (idx >= 0) {
        const existingItem = next[idx] as User & { updatedAt?: string };
        next[idx] = mergeRecordWithOptimisticGuard(existingItem, enriched);
      } else {
        next.unshift(enriched);
      }
    });
    return dedupeUsers(next);
  };

  // Initial Data Loader: Fetches live rows from PocketBase once authenticated
  useEffect(() => {
    if (!isAuthenticated) return;
    let isMounted = true;

    async function loadCentralDatabase() {
      const latestCtx = latestCasesContextRef.current;
      const activeUser = latestCtx.currentUser;
      const activeBranchFilter = latestCtx.selectedBranchFilter;
      const activeBranches = latestCtx.branches;
      const scopeBranchId = canUserViewAllBranches(activeUser)
        ? activeBranchFilter
        : activeUser.branchId || 'kla-hq';
      const scopeBranchObj =
        scopeBranchId && scopeBranchId !== 'all'
          ? activeBranches.find((b) => b.id === scopeBranchId)
          : undefined;
      lastCasesScopeRef.current = scopeBranchId || 'all';

      // Fetch staff, cases, hearings, and branches in parallel with in-flight deduplication
      const staffPromise = refreshStaffFromSupabase(false);

      const casesPromise = (async () => {
        try {
          const staffNameCandidates = !canUserViewAllBranches(activeUser)
            ? Array.from(
                new Set(
                  [
                    activeUser?.name,
                    (activeUser as any)?.fullName,
                    (activeUser as any)?.full_name,
                  ]
                    .map((v) => String(v || '').trim())
                    .filter(Boolean)
                )
              )
            : undefined;
          const liveCases = await SupabaseService.fetchCases({
            branchId: scopeBranchId,
            branchName: scopeBranchObj?.name || activeUser.branchName,
            staffNames: staffNameCandidates,
          });
          if (liveCases && isMounted) {
            const hasValidPbAuth = Boolean(pb.authStore.isValid && pb.authStore.token);
            if (liveCases.length > 0) {
              lastCasesFetchAtRef.current = Date.now();
            }
            setCases((prev) => {
              if (liveCases.length === 0 && !hasValidPbAuth && prev.length > 0) {
                return prev;
              }
              const remoteIds = new Set(liveCases.map((lc) => String(lc.id)));
              const unsyncedLocal = prev.filter(
                (c) => c?.id && String(c.id).startsWith('case-') && !remoteIds.has(String(c.id))
              );
              const preservedOtherBranches =
                scopeBranchId && scopeBranchId !== 'all'
                  ? prev.filter((c) => {
                      if (!c?.id || String(c.id).startsWith('case-') || remoteIds.has(String(c.id))) return false;
                      return resolveBranchId(c.branchId, c.branchName || c.branch) !== scopeBranchId;
                    })
                  : [];
              const combined = [...unsyncedLocal, ...liveCases, ...preservedOtherBranches];
              try {
                localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(combined));
              } catch (e) {}
              return combined;
            });
            setIsServerConnected(true);
            setLastGlobalSync(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
          }
        } catch (err) {
          console.warn('Initial PocketBase cases fetch notice:', err);
        } finally {
          casesFetchInFlightRef.current = null;
          if (pendingForceCasesRefreshRef.current) {
            const queuedOpts = pendingCasesRefreshOptsRef.current || undefined;
            pendingForceCasesRefreshRef.current = false;
            pendingCasesRefreshOptsRef.current = null;
            void fetchFreshDataFromSupabase({ forceRefresh: true, ...(queuedOpts || {}) });
          }
        }
      })();
      casesFetchInFlightRef.current = casesPromise;

      const secondaryPromise = Promise.all([
        SupabaseService.fetchHearings(),
        SupabaseService.fetchBranches(),
        SupabaseService.fetchDocuments(),
      ])
        .then(([pbHearings, pbBranches, pbDocuments]) => {
          if (!isMounted) return;
          if (Array.isArray(pbHearings) && pbHearings.length > 0) setHearings(pbHearings);
          if (Array.isArray(pbBranches) && pbBranches.length > 0) {
            const byId = new Map<string, Branch>();
            pbBranches.forEach((b) => {
              if (b?.id) byId.set(b.id, b);
            });
            INITIAL_BRANCHES.forEach((initBranch) => {
              if (!byId.has(initBranch.id)) {
                byId.set(initBranch.id, {
                  ...initBranch,
                  lawyersCount: 0,
                  activeAdvocates: 0,
                  caseCount: 0,
                });
              }
            });
            setBranches(Array.from(byId.values()));
          }
          if (Array.isArray(pbBranches) && pbBranches.length < INITIAL_BRANCHES.length) {
            void SupabaseService.seedOrSyncBranches({
              branchesToSync: INITIAL_BRANCHES,
              updateExisting: false,
            })
              .then(async (seedRes) => {
                if (!isMounted || !seedRes || (seedRes.seededCount === 0 && seedRes.updatedCount === 0)) {
                  return;
                }
                const refreshed = await SupabaseService.fetchBranches({ skipCache: true });
                if (isMounted && Array.isArray(refreshed) && refreshed.length > 0) {
                  setBranches(refreshed);
                }
              })
              .catch(() => {});
          }
          if (Array.isArray(pbDocuments)) {
            setDocuments((prev) => {
              const remoteIds = new Set(pbDocuments.map((d) => String(d.id)));
              const unsyncedLocal = prev.filter(
                (d) =>
                  d &&
                  !isDemoDocumentRecord(d) &&
                  String(d.id || '').startsWith('doc-') &&
                  !remoteIds.has(String(d.id))
              );
              const merged = [...unsyncedLocal, ...pbDocuments.filter((d) => !isDemoDocumentRecord(d))];
              try {
                localStorage.setItem(LOCAL_STORAGE_KEY_DOCS, JSON.stringify(merged));
              } catch (e) {}
              return merged;
            });
          }
        })
        .catch((pbErr) => {
          console.warn('PocketBase secondary records load notice:', pbErr);
        });

      await Promise.all([staffPromise, casesPromise, secondaryPromise]);
    }

    loadCentralDatabase();
    return () => {
      isMounted = false;
    };
  }, [isAuthenticated]);

  // Refresh cases when active branch scope changes or when opening Cases tab with no loaded records
  useEffect(() => {
    if (!isAuthenticated) return;
    if (activeTab !== 'catalogue' || cases.length > 0) {
      catalogueEmptyRetryDoneRef.current = false;
    }
    const scopeBranchId = canUserViewAllBranches(currentUser)
      ? selectedBranchFilter
      : currentUser.branchId || 'kla-hq';
    if (lastCasesScopeRef.current && lastCasesScopeRef.current !== (scopeBranchId || 'all')) {
      fetchFreshDataFromSupabase({ forceRefresh: false });
    } else if (activeTab === 'catalogue' && cases.length === 0 && !catalogueEmptyRetryDoneRef.current) {
      catalogueEmptyRetryDoneRef.current = true;
      fetchFreshDataFromSupabase({ forceRefresh: true });
    }
  }, [isAuthenticated, selectedBranchFilter, currentUser?.branchId, activeTab, cases.length]);

  // Real-time synchronization via PocketBase subscriptions & browser storage sync
  useEffect(() => {
    if (!isSupabaseConfigured) return;

    let active = true;
    let lastAuthToken = pb.authStore.token || '';
    if (isAuthenticated) {
      try {
        pb.collection('users')
          .subscribe('*', () => {
            if (active) refreshStaffFromSupabase(true);
          })
          .catch(() => {});

        pb.collection('employees')
          .subscribe('*', () => {
            if (active) refreshStaffFromSupabase(true);
          })
          .catch(() => {});

        pb.collection('cases')
          .subscribe('*', () => {
            if (active) fetchFreshDataFromSupabase({ forceRefresh: true });
          })
          .catch(() => {});
      } catch {}
    }

    const unsubAuthStore = pb.authStore.onChange((token, model) => {
      if (!active) return;
      if (pb.authStore.isValid && model) {
        if (!isAuthenticated) {
          if (!Boolean((model as any).is_suspended ?? (model as any).isSuspended)) {
            handleLoginSuccess({ user: model, profile: model });
          }
        } else if (token && token !== lastAuthToken) {
          lastAuthToken = token;
          invalidatePbCache();
          refreshStaffFromSupabase(true);
          fetchFreshDataFromSupabase({ forceRefresh: true });
        }
      }
    });

    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === LOCAL_STORAGE_KEY_USER || e.key === LOCAL_STORAGE_KEY_USERS) {
        refreshStaffFromSupabase(true);
      }
    };
    const handleStaffEmployeesChanged = () => {
      if (active) refreshStaffFromSupabase(true);
    };
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleStaffEmployeesChanged);

    return () => {
      active = false;
      try {
        pb.collection('users').unsubscribe('*').catch(() => {});
        pb.collection('employees').unsubscribe('*').catch(() => {});
        pb.collection('cases').unsubscribe('*').catch(() => {});
        unsubAuthStore?.();
      } catch {}
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleStaffEmployeesChanged);
    };
  }, [isSupabaseConfigured, isAuthenticated]);

  const broadcastCasesSync = () => {
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const ch = new BroadcastChannel('mk-cases-sync');
        ch.postMessage({ type: 'cases-updated', timestamp: Date.now() });
        ch.close();
      }
    } catch {}
  };

  // Live Data Sync via PocketBase polling (with deduplication & cooldown), focus refresh, and cross-tab BroadcastChannel
  useEffect(() => {
    if (!isAuthenticated) return;

    const refreshFromBackend = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      fetchFreshDataFromSupabase();
    };

    const intervalId = window.setInterval(refreshFromBackend, 30000);
    const handleFocus = () => refreshFromBackend();
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshFromBackend();
      }
    };
    const handleCasesStorage = (e: StorageEvent) => {
      if (e.key === LOCAL_STORAGE_KEY_CASES) {
        refreshFromBackend();
      }
    };

    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel('mk-cases-sync');
        channel.onmessage = () => refreshFromBackend();
      }
    } catch {}

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('storage', handleCasesStorage);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('storage', handleCasesStorage);
      if (channel) {
        try {
          channel.close();
        } catch {}
      }
    };
  }, [isAuthenticated, selectedBranchFilter, currentUser?.branchId]);

  // Sync state
  const [syncLogs, setSyncLogs] = useState<SyncLog[]>(INITIAL_SYNC_LOGS);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastGlobalSync, setLastGlobalSync] = useState<string>('Just now');

  // Audit Trail state (Super Admin live compliance logs from Supabase audit_logs table)
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);

  const refreshAuditLogs = async () => {
    if (isSupabaseConfigured) {
      try {
        const logs = await SupabaseService.fetchAuditLogs();
        setAuditLogs(logs);
      } catch (e) {
        console.warn('refreshAuditLogs notice:', e);
      }
    }
  };

  useEffect(() => {
    if (!isAuthenticated) return;
    refreshAuditLogs();
  }, [isAuthenticated]);

  // Modals & Panels
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState<boolean>(false);
  const [selectedCase, setSelectedCase] = useState<CaseItem | null>(null);
  const [isNewCaseModalOpen, setIsNewCaseModalOpenState] = useState<boolean>(false);
  const setIsNewCaseModalOpen = (open: boolean) => {
    if (open) {
      const effectiveUser = getEffectiveUser(currentUser);
      if (isManagingPartnerUser(effectiveUser) || !userPermissions.canCreateCases) {
        showCleanMessage(
          'Read-Only Case Access: Managing Partner can view all cases, add case notes, and export case lists, but cannot add new cases.',
          'warning'
        );
        setIsNewCaseModalOpenState(false);
        return;
      }
    }
    setIsNewCaseModalOpenState(open);
  };
  const [isImportModalOpen, setIsImportModalOpen] = useState<boolean>(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'forgot' | 'reset'>('login');
  const [printableCauseDate, setPrintableCauseDate] = useState<string | null>(null);

  // Local user & interface persistence

  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY_HEARINGS, JSON.stringify(hearings));
    } catch (e) {}
  }, [hearings]);

  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY_DOCS, JSON.stringify(documents));
    } catch (e) {}
  }, [documents]);

  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY_USER, JSON.stringify(currentUser));
    } catch (e) {}
  }, [currentUser]);

  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY_ROLES, JSON.stringify(roles));
    } catch (e) {}
  }, [roles]);

  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(availableUsers));
    } catch (e) {}
  }, [availableUsers]);

  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY_BRANCHES, JSON.stringify(branches));
    } catch (e) {}
  }, [branches]);

  // Multi-Computer Sync: Automatically save state changes to Central Core API
  useEffect(() => {
    const timer = setTimeout(() => {
      const payload: Record<string, any> = {
        cases,
        hearings,
        documents,
        branches,
        roles,
        systemSettings,
      };
      if (hasReconciledStaffRef.current) {
        payload.users = availableUsers;
      }
      fetch('/api/database', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
        .then((res) => {
          if (res.ok) {
            setIsServerConnected(true);
          }
        })
        .catch(() => {
          // offline mode / local storage cache active
        });
    }, 600);
    return () => clearTimeout(timer);
  }, [cases, hearings, documents, branches, availableUsers, roles, systemSettings]);

  // System Settings Management Methods (Super Admin)
  const updateSystemSettings = (updates: Partial<SystemSettings> | ((prev: SystemSettings) => SystemSettings)) => {
    setSystemSettings((prev) => {
      const next = typeof updates === 'function' ? updates(prev) : {
        ...prev,
        ...updates,
        lastUpdated: new Date().toISOString(),
        updatedBy: currentUser.name || 'Firm Super Admin',
      };
      try {
        localStorage.setItem('mk_advocates_system_settings_v2', JSON.stringify(next));
      } catch (e) {}
      setConfiguredPublicHolidays(next.publicHolidays);
      if (next.requisitionSettings) {
        const cleanReqSettings = {
          ...DEFAULT_REQUISITION_SETTINGS,
          ...next.requisitionSettings,
          standardItems: sanitizeRequisitionStandardItems(next.requisitionSettings.standardItems),
        };
        next.requisitionSettings = cleanReqSettings;
        setConfiguredRequisitionStandardItems(cleanReqSettings.standardItems);
        void saveRequisitionSettingsToPocketBase(cleanReqSettings);
      }

      // Immediately push to backend so changes reflect on all machines
      const syncPayload: Record<string, any> = {
        cases,
        hearings,
        documents,
        branches,
        roles,
        systemSettings: next,
      };
      if (hasReconciledStaffRef.current) {
        syncPayload.users = availableUsers;
      }
      fetch('/api/database', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(syncPayload),
      }).catch(() => {});

      return next;
    });
  };

  const resetSystemSettingsToDefault = () => {
    updateSystemSettings(DEFAULT_SYSTEM_SETTINGS);
  };


  // Keep branch case counts in sync with cases
  useEffect(() => {
    setBranches((prev) =>
      prev.map((b) => {
        const isKampala = b.id === 'kla-hq' || b.city.toLowerCase() === 'kampala';
        const count = cases.filter((c) => {
          if (isKampala) {
            return (
              c.branchId === 'kla-hq' ||
              c.branchId === b.id ||
              c.branch?.toLowerCase().includes('kampala') ||
              c.branchName?.toLowerCase().includes('kampala') ||
              c.district?.toLowerCase() === 'kampala' ||
              c.courtStation?.toLowerCase() === 'kampala' ||
              !c.branchId
            );
          }
          // Non-Kampala branches: only cases explicitly uploaded or assigned to this branch
          return (
            c.branchId === b.id ||
            Boolean(c.branch && c.branch.toLowerCase().includes(b.city.toLowerCase())) ||
            Boolean(c.branchName && c.branchName.toLowerCase().includes(b.city.toLowerCase()))
          );
        }).length;

        return {
          ...b,
          caseCount: count,
        };
      })
    );
  }, [cases]);

  // Role Management Methods (Super Admin)
  const addCustomRole = (roleData: Omit<CustomRole, 'id' | 'isSystem'>) => {
    if (!userPermissions.canManageRoles) return;
    const newRole: CustomRole = {
      ...roleData,
      id: `role-custom-${Date.now()}`,
      isSystem: false,
      createdAt: new Date().toISOString(),
      createdBy: currentUser.name,
      assignedUsersCount: 0,
    };
    setRoles((prev) => [...prev, newRole]);
  };

  const updateCustomRole = (roleId: string, updates: Partial<CustomRole>) => {
    if (!userPermissions.canManageRoles) return;
    setRoles((prev) =>
      prev.map((r) => (r.id === roleId ? { ...r, ...updates } : r))
    );
  };

  const deleteCustomRole = (roleId: string): boolean => {
    if (!userPermissions.canManageRoles) return false;
    const target = roles.find((r) => r.id === roleId);
    if (!target || target.isSystem || target.isSuperAdmin) return false;
    setRoles((prev) => prev.filter((r) => r.id !== roleId));
    return true;
  };

  const assignUserRole = async (userId: string, roleId: string): Promise<{ success: boolean; error?: string; warning?: string }> => {
    if (!userPermissions.canManageUsers && !userPermissions.canManageRoles) {
      return { success: false, error: 'Permission denied: Super Admin authorization required.' };
    }
    const role = roles.find((r) => r.id === roleId);
    if (!role) return { success: false, error: 'Selected role not found.' };
    const roleMeta = resolveUserRoleMeta(role.id, role.id, Boolean(role.isSuperAdmin));
    const isCustom = role.id.startsWith('role-custom-');

    return await updateUser(userId, {
      roleId: isCustom ? role.id : roleMeta.roleId,
      role: (isCustom ? role.id : roleMeta.role) as any,
      roleTitle: isCustom ? role.name : roleMeta.roleTitle,
      isSuperAdmin: isCustom ? false : roleMeta.isSuperAdmin,
      isBranchAdmin: isCustom ? false : roleMeta.isBranchAdmin,
    });
  };

  // Refresh Staff directly from PocketBase users collection (deduplicated unless forced)
  const refreshStaffFromSupabase = async (forceRefresh: boolean = false) => {
    if (!forceRefresh && staffFetchInFlightRef.current) {
      return staffFetchInFlightRef.current;
    }
    const run = (async () => {
      try {
        const {
          users: liveStaff,
          authoritative,
          deletedEmails,
          deletedIds,
        } = await SupabaseService.fetchStaffWithMeta({
          skipCache: forceRefresh,
        });
        hasReconciledStaffRef.current = true;
        if (Array.isArray(liveStaff) && (liveStaff.length > 0 || authoritative)) {
          setAvailableUsers((prev) => {
            const merged = mergeStaffDirectory(prev, liveStaff, {
              pruneMissing: authoritative,
              deletedEmails,
              deletedIds,
            });
            try {
              localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(merged));
            } catch (e) {}
            return merged;
          });

          // Keep current logged-in user in sync with fresh database profile
          setCurrentUser((current) => {
            if (!current || !current.email) return current;
            const cleanCurEmail = current.email.trim().toLowerCase();
            const fresh = liveStaff.find(
              (u) => (current.id && u.id === current.id) || (current.email && u.email.toLowerCase() === cleanCurEmail)
            );
            if (!fresh && authoritative && cleanCurEmail !== 'infosightug@gmail.com') {
              pb.authStore.clear();
              clearCachedUserProfile();
              setIsAuthenticated(false);
              return EMPTY_USER;
            }
            if (fresh) {
              if (Boolean(fresh.isSuspended) && cleanCurEmail !== 'infosightug@gmail.com') {
                pb.authStore.clear();
                clearCachedUserProfile();
                setIsAuthenticated(false);
                return EMPTY_USER;
              }
              cacheUserProfile(fresh);
              if (!canUserViewAllBranches(fresh)) {
                setSelectedBranchFilter(fresh.branchId);
              }
              return fresh;
            }
            return current;
          });
        }
      } catch (err) {
        console.warn('Error refreshing staff from PocketBase users:', err);
      } finally {
        staffFetchInFlightRef.current = null;
      }
    })();
    staffFetchInFlightRef.current = run;
    return run;
  };

  // Fetch user profile directly from PocketBase `users` collection
  const fetchUserProfile = async (targetUserId?: string): Promise<User | null> => {
    try {
      const targetId = targetUserId || currentUser?.id;
      const targetEmail = currentUser?.email;

      let freshProfile: any = null;
      if (targetId && isValidPocketBaseId(targetId)) {
        freshProfile = await pb.collection('users').getOne(targetId).catch(() => null);
      }

      if (!freshProfile && targetEmail) {
        freshProfile = await pb
          .collection('users')
          .getFirstListItem(`email="${escapePbFilterValue(targetEmail.trim().toLowerCase())}"`)
          .catch(() => null);
      }

      if (freshProfile) {
        const em = String(freshProfile.email || targetEmail || '').trim().toLowerCase();
        const localOverrides = readLocalHrOverrides();
        const ov =
          (em ? localOverrides[em] : undefined) ||
          (freshProfile.id ? localOverrides[String(freshProfile.id).toLowerCase()] : undefined) ||
          {};
        let matchedEmp: any = null;
        if (em) {
          matchedEmp = await pb
            .collection('employees')
            .getFirstListItem(`email="${escapePbFilterValue(em)}"`)
            .catch(() => null);
        }
        const linkedEmpRoleTitle = sanitizeRoleInputValue(matchedEmp?.role_title || matchedEmp?.job_title);
        const linkedEmpRole = sanitizeRoleInputValue(matchedEmp?.role);
        const linkedEmpRoleId = sanitizeRoleInputValue(matchedEmp?.role_id || matchedEmp?.roleId);
        const ovUpdatedMs = Date.parse(String(ov?.updated_at || ov?.updatedAt || '')) || 0;
        const pbUpdatedMs = Date.parse(String(freshProfile.updated || freshProfile.updated_at || '')) || 0;
        const empUpdatedMsForProfile =
          Date.parse(String(matchedEmp?.updated || matchedEmp?.updated_at || '')) || 0;
        const rawPbRole = sanitizeRoleInputValue(freshProfile.role);
        const rawPbRoleId = sanitizeRoleInputValue(freshProfile.role_id);
        const rawPbRoleTitle = sanitizeRoleInputValue(freshProfile.role_title || freshProfile.job_title);
        const ovRole = sanitizeRoleInputValue(ov?.role);
        const ovRoleId = sanitizeRoleInputValue(ov?.role_id || ov?.roleId);
        const ovRoleTitle = sanitizeRoleInputValue(ov?.role_title || ov?.roleTitle || ov?.job_title || ov?.jobTitle);
        const pbHasExplicitRole = Boolean(
          rawPbRoleId ||
            rawPbRoleTitle ||
            (rawPbRole &&
              rawPbRole.toLowerCase() !== 'lawyer' &&
              rawPbRole.toLowerCase() !== 'staff' &&
              rawPbRole.toLowerCase() !== 'user')
        );
        const empHasExplicitRole = Boolean(linkedEmpRole || linkedEmpRoleId || linkedEmpRoleTitle);
        const preferOvRole =
          Boolean(ovRole || ovRoleId || ovRoleTitle) &&
          (ovUpdatedMs >= Math.max(pbUpdatedMs, empUpdatedMsForProfile) - 5000 ||
            (!pbHasExplicitRole && !empHasExplicitRole));
        const preferEmpRole = Boolean(
          !preferOvRole &&
            empHasExplicitRole &&
            ((empUpdatedMsForProfile > 0 && empUpdatedMsForProfile > pbUpdatedMs + 2000) ||
              !pbHasExplicitRole)
        );
        const preferEmpTitle = Boolean(
          !preferOvRole &&
            linkedEmpRoleTitle &&
            (preferEmpRole || (empUpdatedMsForProfile > 0 && empUpdatedMsForProfile > pbUpdatedMs + 2000))
        );
        const resolvedProfileRoleTitle = preferOvRole
          ? (ovRoleTitle || rawPbRoleTitle || linkedEmpRoleTitle || undefined)
          : preferEmpTitle
          ? (linkedEmpRoleTitle || rawPbRoleTitle || ovRoleTitle || undefined)
          : (rawPbRoleTitle || ovRoleTitle || linkedEmpRoleTitle || undefined);
        const preferOvBranch =
          Boolean(ov?.branch_id || ov?.branch_name) &&
          ovUpdatedMs >= pbUpdatedMs - 5000;
        const resolveProfileBool = (
          snakeKey:
            | 'has_user_account'
            | 'is_system_user'
            | 'is_level1_approver'
            | 'is_level2_approver'
            | 'is_final_approver',
          camelKey:
            | 'hasUserAccount'
            | 'isSystemUser'
            | 'isLevel1Approver'
            | 'isLevel2Approver'
            | 'isFinalApprover',
          fallbackVal: boolean
        ): boolean => {
          if (ov && (ov[snakeKey] !== undefined || ov[camelKey] !== undefined)) {
            return Boolean(ov[snakeKey] ?? ov[camelKey]);
          }
          if (matchedEmp && (matchedEmp[snakeKey] !== undefined || matchedEmp[camelKey] !== undefined)) {
            return Boolean(matchedEmp[snakeKey] ?? matchedEmp[camelKey]);
          }
          if (freshProfile[snakeKey] !== undefined || freshProfile[camelKey] !== undefined) {
            return Boolean(freshProfile[snakeKey] ?? freshProfile[camelKey]);
          }
          return fallbackVal;
        };
        const hasAccountFlag = resolveProfileBool('has_user_account', 'hasUserAccount', true);
        const isSysFlag = resolveProfileBool('is_system_user', 'isSystemUser', hasAccountFlag);
        const rawProfileL1 = resolveProfileBool('is_level1_approver', 'isLevel1Approver', false);
        const rawProfileL2 = resolveProfileBool('is_level2_approver', 'isLevel2Approver', false);
        const rawProfileFinal = resolveProfileBool('is_final_approver', 'isFinalApprover', false);
        const explicitProfileCanApprove: boolean | undefined =
          typeof matchedEmp?.can_approve_leave === 'boolean' &&
          !(ov && typeof ov.can_approve_leave === 'boolean' && ovUpdatedMs >= empUpdatedMsForProfile - 5000)
            ? matchedEmp.can_approve_leave
            : ov && (typeof ov.can_approve_leave === 'boolean' || typeof ov.canApproveLeave === 'boolean')
            ? Boolean(ov.can_approve_leave ?? ov.canApproveLeave)
            : typeof matchedEmp?.can_approve_leave === 'boolean'
            ? matchedEmp.can_approve_leave
            : typeof freshProfile?.can_approve_leave === 'boolean'
            ? freshProfile.can_approve_leave
            : typeof freshProfile?.canApproveLeave === 'boolean'
            ? freshProfile.canApproveLeave
            : undefined;
        const resolvedProfileCanApprove =
          explicitProfileCanApprove !== undefined
            ? explicitProfileCanApprove
            : Boolean(rawProfileL1 || rawProfileL2 || rawProfileFinal);
        const hydrateProfileAllFromCan =
          explicitProfileCanApprove === true && !rawProfileL1 && !rawProfileL2 && !rawProfileFinal;
        const enrichedProfile = {
          ...freshProfile,
          role: preferOvRole
            ? (ovRole || (preferEmpRole ? linkedEmpRole : rawPbRole) || rawPbRole || linkedEmpRole)
            : preferEmpRole
            ? (linkedEmpRole || rawPbRole || ovRole)
            : pbHasExplicitRole
            ? rawPbRole
            : (ovRole || linkedEmpRole || rawPbRole),
          role_id: preferOvRole
            ? (ovRoleId || rawPbRoleId || linkedEmpRoleId || undefined)
            : preferEmpRole
            ? (linkedEmpRoleId || rawPbRoleId || ovRoleId || undefined)
            : (rawPbRoleId || ovRoleId || linkedEmpRoleId || undefined),
          role_title: resolvedProfileRoleTitle,
          ...(preferOvRole && ov?.is_super_admin !== undefined ? { is_super_admin: Boolean(ov.is_super_admin) } : {}),
          ...(preferOvBranch
            ? {
                branch_id: ov.branch_id || freshProfile.branch_id,
                branch_name:
                  ov.branch_name ||
                  ov.branchName ||
                  ov.branch ||
                  freshProfile.branch_name ||
                  freshProfile.branch,
              }
            : {}),
          job_title: resolvedProfileRoleTitle,
          has_user_account: hasAccountFlag,
          is_system_user: isSysFlag,
          can_approve_leave: resolvedProfileCanApprove,
          canApproveLeave: resolvedProfileCanApprove,
          is_level1_approver:
            explicitProfileCanApprove === false ? false : hydrateProfileAllFromCan ? true : rawProfileL1,
          is_level2_approver:
            explicitProfileCanApprove === false ? false : hydrateProfileAllFromCan ? true : rawProfileL2,
          is_final_approver:
            explicitProfileCanApprove === false ? false : hydrateProfileAllFromCan ? true : rawProfileFinal,
        };
        const updatedUser = mapRowToUser(enrichedProfile);

        if (!targetUserId || targetUserId === currentUser.id) {
          setCurrentUser(updatedUser);
          cacheUserProfile(updatedUser);
        }

        await refreshStaffFromSupabase();
        return updatedUser;
      }

      await refreshStaffFromSupabase();
      return currentUser;
    } catch (err) {
      console.warn('Error in fetchUserProfile from PocketBase:', err);
      await refreshStaffFromSupabase();
      return currentUser;
    }
  };

  // User Management Methods (Super Admin: Add, Edit, Suspend, Delete)
  const addUser = async (userData: Partial<User>): Promise<{ success: boolean; error?: string; warning?: string; supabaseSynced?: boolean; user?: User }> => {
    if (!userPermissions.canManageUsers && !isUserAdmin(currentUser)) {
      return { success: false, error: 'Permission denied: Super Admin authorization required.' };
    }
    const resolvedFullName = String(userData.name || (userData as any).full_name || '').trim();
    if (!resolvedFullName || !userData.email?.trim()) {
      return { success: false, error: 'Full name and email address are required.' };
    }

    const cleanEmail = userData.email.trim().toLowerCase();
    const exists = availableUsers.some((u) => u.email.toLowerCase() === cleanEmail);
    if (exists) {
      return { success: false, error: 'A staff member with this email address already exists.' };
    }

    const requestedRoleId = String(userData.roleId || (userData as any).role_id || userData.role || '').trim();
    const assignedRole =
      roles.find((r) => r.id === requestedRoleId) ||
      roles.find((r) => r.id === 'role-advocate') ||
      roles[0];
    const requestedBranchId = String(userData.branchId || (userData as any).branch_id || '').trim();
    const requestedBranchName = String(userData.branchName || (userData as any).branch_name || (userData as any).branch || '').trim();
    const selectedBranch =
      branches.find(
        (b) =>
          (requestedBranchId && (b.id === requestedBranchId || b.name.toLowerCase() === requestedBranchId.toLowerCase())) ||
          (requestedBranchName && (b.name.toLowerCase() === requestedBranchName.toLowerCase() || b.city.toLowerCase() === requestedBranchName.toLowerCase()))
      ) ||
      branches.find((b) => b.id === 'kla-hq' || b.isHeadquarters) ||
      branches[0];
    const branchMeta = resolveBranchMeta(
      selectedBranch?.id || requestedBranchId || 'kla-hq',
      selectedBranch?.name || requestedBranchName
    );
    const roleMeta = resolveUserRoleMeta(assignedRole.id, assignedRole.id, Boolean(assignedRole.isSuperAdmin), cleanEmail);
    const initialPass = userData.password?.trim() || 'MK@Law2026';

    const isEmployeeFlag =
      userData.isEmployee !== undefined
        ? Boolean(userData.isEmployee)
        : (userData as any).is_employee !== undefined
        ? Boolean((userData as any).is_employee)
        : true;
    const requestedEmployeeId =
      userData.employeeId || (userData as any).employee_id || null;

    const isCustomAssigned = assignedRole.id.startsWith('role-custom-');
    const canonicalNewRoleTitle =
      sanitizeRoleInputValue(
        userData.roleTitle || (userData as any).role_title || userData.jobTitle || userData.job_title
      ) || (isCustomAssigned ? assignedRole.name : roleMeta.roleTitle);
    const newUser: User = {
      id: generateUuid(),
      name: resolvedFullName,
      email: cleanEmail,
      role: (isCustomAssigned ? assignedRole.id : roleMeta.role) as any,
      roleId: isCustomAssigned ? assignedRole.id : roleMeta.roleId,
      roleTitle: canonicalNewRoleTitle,
      role_title: canonicalNewRoleTitle,
      jobTitle: canonicalNewRoleTitle,
      job_title: canonicalNewRoleTitle,
      branchId: branchMeta.id,
      branchName: branchMeta.name,
      isSuperAdmin: isCustomAssigned ? false : roleMeta.isSuperAdmin,
      isBranchAdmin: isCustomAssigned ? false : roleMeta.isBranchAdmin,
      can_import_mortgages: Boolean(userData.can_import_mortgages ?? userData.canImportMortgages ?? assignedRole.permissions?.can_import_mortgages),
      canImportMortgages: Boolean(userData.can_import_mortgages ?? userData.canImportMortgages ?? assignedRole.permissions?.can_import_mortgages),
      isSuspended: false,
      status: 'Active',
      isActive: true,
      is_active: true,
      password: initialPass,
      temporaryPassword: initialPass,
      mustChangePassword: userData.mustChangePassword !== false,
      advocateRollNo: (userData.advocateRollNo || (userData as any).advocate_roll_no || '').trim() || undefined,
      isEmployee: isEmployeeFlag,
      is_employee: isEmployeeFlag,
      hasUserAccount: true,
      has_user_account: true,
      isSystemUser: true,
      is_system_user: true,
      employeeId: requestedEmployeeId,
      employee_id: requestedEmployeeId,
      isLevel1Approver: Boolean(userData.isLevel1Approver ?? userData.is_level1_approver),
      is_level1_approver: Boolean(userData.isLevel1Approver ?? userData.is_level1_approver),
      isLevel2Approver: Boolean(userData.isLevel2Approver ?? userData.is_level2_approver),
      is_level2_approver: Boolean(userData.isLevel2Approver ?? userData.is_level2_approver),
      isFinalApprover: Boolean(userData.isFinalApprover ?? userData.is_final_approver),
      is_final_approver: Boolean(userData.isFinalApprover ?? userData.is_final_approver),
      canApproveLeave: Boolean(
        userData.canApproveLeave ??
          userData.can_approve_leave ??
          (userData.isLevel1Approver ||
            userData.is_level1_approver ||
            userData.isLevel2Approver ||
            userData.is_level2_approver ||
            userData.isFinalApprover ||
            userData.is_final_approver)
      ),
      can_approve_leave: Boolean(
        userData.canApproveLeave ??
          userData.can_approve_leave ??
          (userData.isLevel1Approver ||
            userData.is_level1_approver ||
            userData.isLevel2Approver ||
            userData.is_level2_approver ||
            userData.isFinalApprover ||
            userData.is_final_approver)
      ),
    };

    const insertRes = await SupabaseService.insertStaff(newUser);
    if (!insertRes.success) {
      return {
        success: false,
        supabaseSynced: false,
        error: insertRes.error || 'Failed to create staff user account.',
      };
    }

    const linkedEmployeeId = insertRes.data?.employee_id || requestedEmployeeId || null;
    const provisionedCanApprove = Boolean(
      insertRes.data?.can_approve_leave ??
        insertRes.data?.canApproveLeave ??
        newUser.canApproveLeave
    );
    const provisionedUser: User = {
      ...newUser,
      id: insertRes.data?.id ? String(insertRes.data.id) : newUser.id,
      employeeId: linkedEmployeeId,
      employee_id: linkedEmployeeId,
      userId: insertRes.data?.id ? String(insertRes.data.id) : null,
      user_id: insertRes.data?.id ? String(insertRes.data.id) : null,
      canApproveLeave: provisionedCanApprove,
      can_approve_leave: provisionedCanApprove,
      isLevel1Approver: Boolean(insertRes.data?.is_level1_approver ?? newUser.isLevel1Approver),
      is_level1_approver: Boolean(insertRes.data?.is_level1_approver ?? newUser.isLevel1Approver),
      isLevel2Approver: Boolean(insertRes.data?.is_level2_approver ?? newUser.isLevel2Approver),
      is_level2_approver: Boolean(insertRes.data?.is_level2_approver ?? newUser.isLevel2Approver),
      isFinalApprover: Boolean(insertRes.data?.is_final_approver ?? newUser.isFinalApprover),
      is_final_approver: Boolean(insertRes.data?.is_final_approver ?? newUser.isFinalApprover),
    };

    setAvailableUsers((prev) => {
      const filtered = prev.filter((u) => u.id !== provisionedUser.id && u.email.toLowerCase() !== cleanEmail);
      const updated = [provisionedUser, ...filtered];
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(updated));
      } catch (e) {}
      return updated;
    });

    await refreshStaffFromSupabase(true);

    return {
      success: true,
      supabaseSynced: true,
      warning: insertRes.warning,
      user: provisionedUser,
    };
  };

  // Super Admin can edit/change user details including name, email, password, role, branch
  const updateUser = async (userId: string, updates: Partial<User>): Promise<{ success: boolean; error?: string; warning?: string }> => {
    if (!userPermissions.canManageUsers && !isUserAdmin(currentUser)) {
      return { success: false, error: 'Permission denied: Super Admin authorization required.' };
    }

    const cleanRequestedEmail = updates.email ? updates.email.trim().toLowerCase() : '';
    const target =
      availableUsers.find(
        (u) =>
          u.id === userId ||
          u.userId === userId ||
          u.user_id === userId ||
          u.employeeId === userId ||
          u.employee_id === userId ||
          (cleanRequestedEmail && u.email && u.email.trim().toLowerCase() === cleanRequestedEmail)
      ) ||
      (currentUser.id === userId ? currentUser : undefined);
    if (!target) {
      return { success: false, error: 'Staff account not found.' };
    }

    const cleanUpdatedEmail = updates.email !== undefined ? updates.email.trim().toLowerCase() : target.email.toLowerCase();

    if (updates.email && cleanUpdatedEmail !== target.email.toLowerCase()) {
      const emailTaken = availableUsers.some(
        (u) => u.id !== userId && u.email.toLowerCase() === cleanUpdatedEmail
      );
      if (emailTaken) {
        return { success: false, error: 'Another staff user already uses this email address.' };
      }
    }

    const hasBranchUpdate = updates.branchId !== undefined || updates.branchName !== undefined;
    const requestedBranchObj = hasBranchUpdate ? branches.find((b) => b.id === updates.branchId) : undefined;
    const branchMeta = hasBranchUpdate
      ? resolveBranchMeta(updates.branchId || target.branchId, updates.branchName || requestedBranchObj?.name || target.branchName)
      : resolveBranchMeta(target.branchId, target.branchName);

    const actorEffective = getEffectiveUser(currentUser);
    const actorCanEditSystemFlags = isStrictSuperAdmin(actorEffective);
    const isSelfTarget = Boolean(
      (actorEffective?.id && target.id && String(actorEffective.id) === String(target.id)) ||
        (actorEffective?.email &&
          target.email &&
          String(actorEffective.email).toLowerCase() === String(target.email).toLowerCase())
    );

    const cleanRequestedRole = sanitizeRoleInputValue(updates.role);
    const cleanRequestedRoleId = sanitizeRoleInputValue(updates.roleId || (updates as any).role_id);
    const cleanRequestedRoleTitle = sanitizeRoleInputValue(
      updates.roleTitle || (updates as any).role_title || updates.jobTitle || updates.job_title
    );
    const hasRoleUpdate = actorCanEditSystemFlags && Boolean(cleanRequestedRoleId || cleanRequestedRole);
    const resolvedRoleId = cleanRequestedRoleId || (cleanRequestedRole.startsWith('role-') ? cleanRequestedRole : undefined);
    const roleObj = resolvedRoleId ? roles.find((r) => r.id === resolvedRoleId) : undefined;
    const roleMeta = hasRoleUpdate
      ? (roleObj && roleObj.id.startsWith('role-custom-')
        ? {
            roleId: roleObj.id,
            role: roleObj.id,
            roleTitle: roleObj.name,
            isSuperAdmin: false,
            isBranchAdmin: false,
          }
        : resolveUserRoleMeta(
            cleanRequestedRole,
            resolvedRoleId || cleanRequestedRole,
            roleObj ? roleObj.isSuperAdmin : updates.isSuperAdmin,
            cleanUpdatedEmail,
            cleanRequestedRoleTitle || roleObj?.name
          ))
      : null;

    const newPassword = updates.password !== undefined && updates.password.trim() !== '' ? updates.password.trim() : target.password;
    const nowIso = new Date().toISOString();

    const nextCanImportMortgages = actorCanEditSystemFlags && (updates.can_import_mortgages !== undefined || updates.canImportMortgages !== undefined)
      ? Boolean(updates.can_import_mortgages ?? updates.canImportMortgages)
      : Boolean(target.can_import_mortgages ?? target.canImportMortgages);

    const nextIsEmployee = actorCanEditSystemFlags && (updates.isEmployee !== undefined || (updates as any).is_employee !== undefined)
      ? Boolean(updates.isEmployee ?? (updates as any).is_employee)
      : target.isEmployee !== undefined
      ? Boolean(target.isEmployee)
      : true;
    const nextEmployeeId =
      updates.employeeId !== undefined || (updates as any).employee_id !== undefined
        ? updates.employeeId ?? (updates as any).employee_id
        : target.employeeId ?? target.employee_id ?? null;
    const nextMustChangePassword =
      actorCanEditSystemFlags || (isSelfTarget && updates.mustChangePassword === false)
        ? (updates.mustChangePassword !== undefined ? updates.mustChangePassword : target.mustChangePassword)
        : target.mustChangePassword;

    const resolvedFinalRoleTitle = roleMeta
      ? (roleMeta.roleId.startsWith('role-custom-')
          ? (cleanRequestedRoleTitle || roleObj?.name || roleMeta.roleTitle)
          : resolveRoleDisplayTitle(
              roleMeta.role,
              cleanRequestedRoleTitle || roleObj?.name || roleMeta.roleTitle,
              roleMeta.roleId
            ))
      : resolveRoleDisplayTitle(
          target.role,
          cleanRequestedRoleTitle || target.roleTitle || target.jobTitle,
          target.roleId
        );

    const { jobTitle: _ignoredJobTitle, job_title: _ignoredJobTitleSnake, ...cleanUpdateBase } = updates as any;
    const mergedUpdates: Partial<User> & { previousEmail?: string; updatedAt?: string } = {
      ...cleanUpdateBase,
      previousEmail: target.email,
      updatedAt: nowIso,
      name: updates.name !== undefined ? updates.name.trim() : target.name,
      email: cleanUpdatedEmail,
      roleId: roleMeta ? roleMeta.roleId : target.roleId,
      role: (roleMeta ? roleMeta.role : target.role) as any,
      roleTitle: resolvedFinalRoleTitle,
      role_title: resolvedFinalRoleTitle,
      branchId: branchMeta.id,
      branchName: branchMeta.name,
      isSuperAdmin: actorCanEditSystemFlags
        ? (roleMeta ? roleMeta.isSuperAdmin : (updates.isSuperAdmin !== undefined ? Boolean(updates.isSuperAdmin) : Boolean(target.isSuperAdmin)))
        : Boolean(target.isSuperAdmin),
      isBranchAdmin: actorCanEditSystemFlags
        ? (roleMeta ? roleMeta.isBranchAdmin : (updates.isBranchAdmin !== undefined ? Boolean(updates.isBranchAdmin) : Boolean(target.isBranchAdmin)))
        : Boolean(target.isBranchAdmin),
      can_import_mortgages: nextCanImportMortgages,
      canImportMortgages: nextCanImportMortgages,
      isEmployee: nextIsEmployee,
      is_employee: nextIsEmployee,
      hasUserAccount: true,
      has_user_account: true,
      isSystemUser: true,
      is_system_user: true,
      employeeId: nextEmployeeId,
      employee_id: nextEmployeeId,
      isLevel1Approver: actorCanEditSystemFlags && (updates.isLevel1Approver !== undefined || updates.is_level1_approver !== undefined)
        ? Boolean(updates.isLevel1Approver ?? updates.is_level1_approver)
        : Boolean(target.isLevel1Approver ?? target.is_level1_approver),
      is_level1_approver: actorCanEditSystemFlags && (updates.isLevel1Approver !== undefined || updates.is_level1_approver !== undefined)
        ? Boolean(updates.isLevel1Approver ?? updates.is_level1_approver)
        : Boolean(target.isLevel1Approver ?? target.is_level1_approver),
      isLevel2Approver: actorCanEditSystemFlags && (updates.isLevel2Approver !== undefined || updates.is_level2_approver !== undefined)
        ? Boolean(updates.isLevel2Approver ?? updates.is_level2_approver)
        : Boolean(target.isLevel2Approver ?? target.is_level2_approver),
      is_level2_approver: actorCanEditSystemFlags && (updates.isLevel2Approver !== undefined || updates.is_level2_approver !== undefined)
        ? Boolean(updates.isLevel2Approver ?? updates.is_level2_approver)
        : Boolean(target.isLevel2Approver ?? target.is_level2_approver),
      isFinalApprover: actorCanEditSystemFlags && (updates.isFinalApprover !== undefined || updates.is_final_approver !== undefined)
        ? Boolean(updates.isFinalApprover ?? updates.is_final_approver)
        : Boolean(target.isFinalApprover ?? target.is_final_approver),
      is_final_approver: actorCanEditSystemFlags && (updates.isFinalApprover !== undefined || updates.is_final_approver !== undefined)
        ? Boolean(updates.isFinalApprover ?? updates.is_final_approver)
        : Boolean(target.isFinalApprover ?? target.is_final_approver),
      ...(() => {
        const hasFlagUpdate =
          actorCanEditSystemFlags &&
          (updates.canApproveLeave !== undefined ||
            updates.can_approve_leave !== undefined ||
            updates.isLevel1Approver !== undefined ||
            updates.is_level1_approver !== undefined ||
            updates.isLevel2Approver !== undefined ||
            updates.is_level2_approver !== undefined ||
            updates.isFinalApprover !== undefined ||
            updates.is_final_approver !== undefined);
        const nextL1 =
          actorCanEditSystemFlags && (updates.isLevel1Approver !== undefined || updates.is_level1_approver !== undefined)
            ? Boolean(updates.isLevel1Approver ?? updates.is_level1_approver)
            : Boolean(target.isLevel1Approver ?? target.is_level1_approver);
        const nextL2 =
          actorCanEditSystemFlags && (updates.isLevel2Approver !== undefined || updates.is_level2_approver !== undefined)
            ? Boolean(updates.isLevel2Approver ?? updates.is_level2_approver)
            : Boolean(target.isLevel2Approver ?? target.is_level2_approver);
        const nextFinal =
          actorCanEditSystemFlags && (updates.isFinalApprover !== undefined || updates.is_final_approver !== undefined)
            ? Boolean(updates.isFinalApprover ?? updates.is_final_approver)
            : Boolean(target.isFinalApprover ?? target.is_final_approver);
        const nextCanApprove = hasFlagUpdate
          ? updates.canApproveLeave !== undefined || updates.can_approve_leave !== undefined
            ? Boolean(updates.canApproveLeave ?? updates.can_approve_leave)
            : Boolean(nextL1 || nextL2 || nextFinal)
          : Boolean(
              target.canApproveLeave ??
                target.can_approve_leave ??
                (nextL1 || nextL2 || nextFinal)
            );
        return {
          canApproveLeave: nextCanApprove,
          can_approve_leave: nextCanApprove,
        };
      })(),
      password: updates.password !== undefined && updates.password.trim() !== '' ? updates.password.trim() : undefined,
      ...((updates as any).oldPassword ? { oldPassword: String((updates as any).oldPassword).trim() } : {}),
      mustChangePassword: nextMustChangePassword,
      isSuspended: actorCanEditSystemFlags ? updates.isSuspended : target.isSuspended,
      advocateRollNo: updates.advocateRollNo !== undefined ? updates.advocateRollNo.trim() : target.advocateRollNo,
    };

    const optimisticIsSuspended = Boolean(mergedUpdates.isSuspended);
    const optimisticStatus = optimisticIsSuspended ? 'Inactive' : 'Active';
    const optimisticUpdatedUser: User & { updatedAt?: string } = {
      ...target,
      name: mergedUpdates.name || target.name,
      email: mergedUpdates.email || target.email,
      password: newPassword,
      temporaryPassword: updates.mustChangePassword ? newPassword : target.temporaryPassword,
      mustChangePassword: mergedUpdates.mustChangePassword,
      roleId: mergedUpdates.roleId,
      role_id: mergedUpdates.roleId,
      role: (mergedUpdates.role || target.role) as any,
      roleTitle: mergedUpdates.roleTitle || target.roleTitle,
      role_title: mergedUpdates.roleTitle || target.roleTitle,
      jobTitle: mergedUpdates.roleTitle || target.roleTitle,
      job_title: mergedUpdates.roleTitle || target.roleTitle,
      branchId: branchMeta.id,
      branchName: branchMeta.name,
      advocateRollNo: mergedUpdates.advocateRollNo,
      isSuperAdmin: mergedUpdates.isSuperAdmin,
      isBranchAdmin: mergedUpdates.isBranchAdmin,
      can_import_mortgages: nextCanImportMortgages,
      canImportMortgages: nextCanImportMortgages,
      isSuspended: optimisticIsSuspended,
      status: optimisticStatus,
      isActive: !optimisticIsSuspended,
      is_active: !optimisticIsSuspended,
      isEmployee: nextIsEmployee,
      is_employee: nextIsEmployee,
      hasUserAccount: true,
      has_user_account: true,
      isSystemUser: true,
      is_system_user: true,
      employeeId: nextEmployeeId,
      employee_id: nextEmployeeId,
      canApproveLeave: mergedUpdates.canApproveLeave,
      can_approve_leave: mergedUpdates.can_approve_leave,
      isLevel1Approver: mergedUpdates.isLevel1Approver,
      is_level1_approver: mergedUpdates.is_level1_approver,
      isLevel2Approver: mergedUpdates.isLevel2Approver,
      is_level2_approver: mergedUpdates.is_level2_approver,
      isFinalApprover: mergedUpdates.isFinalApprover,
      is_final_approver: mergedUpdates.is_final_approver,
      updatedAt: nowIso,
    };

    // 1. Optimistic local state update for instant UI and permission re-evaluation
    setAvailableUsers((prev) => {
      const updatedList = prev.map((u) => {
        if (u.id === userId || (u.email && target.email && u.email.toLowerCase() === target.email.toLowerCase())) {
          if (currentUser.id === userId || (currentUser.email && target.email && currentUser.email.toLowerCase() === target.email.toLowerCase())) {
            setCurrentUser(optimisticUpdatedUser);
            cacheUserProfile(optimisticUpdatedUser);
            if (!canUserViewAllBranches(optimisticUpdatedUser)) {
              setSelectedBranchFilter(optimisticUpdatedUser.branchId);
            }
          }
          return optimisticUpdatedUser;
        }
        return u;
      });
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(updatedList));
      } catch (e) {}
      return updatedList;
    });

    // 2. Perform real update across PocketBase users & linked employees collections
    try {
      const effectivePbTargetId =
        (target.userId && /^[a-zA-Z0-9]{15}$/.test(String(target.userId)) ? String(target.userId) : '') ||
        (target.user_id && /^[a-zA-Z0-9]{15}$/.test(String(target.user_id)) ? String(target.user_id) : '') ||
        userId;
      const res = await SupabaseService.updateStaff(effectivePbTargetId, {
        ...mergedUpdates,
        userId: effectivePbTargetId,
        user_id: effectivePbTargetId,
      });
      let authoritativeUser: User & { updatedAt?: string } = { ...optimisticUpdatedUser };

      if (res.data) {
        const p = res.data;
        const bMeta = resolveBranchMeta(
          p.branch_id || branchMeta.id,
          p.branch_name || (p as any).branchName || p.branch || branchMeta.name
        );
        const effectiveReturnedRole = p.role || mergedUpdates.role;
        const effectiveReturnedRoleId = p.role_id || mergedUpdates.roleId;
        const effectiveReturnedRoleTitle =
          p.role_title || mergedUpdates.roleTitle || optimisticUpdatedUser.roleTitle;
        const rMeta = (effectiveReturnedRoleId || '').startsWith('role-custom-')
          ? { roleId: effectiveReturnedRoleId!, role: effectiveReturnedRoleId!, roleTitle: effectiveReturnedRoleTitle || 'Custom Role', isSuperAdmin: false, isBranchAdmin: false }
          : resolveUserRoleMeta(
              effectiveReturnedRole,
              effectiveReturnedRoleId,
              Boolean(p.is_super_admin ?? mergedUpdates.isSuperAdmin),
              p.email || cleanUpdatedEmail,
              effectiveReturnedRoleTitle
            );

        const resolvedCanImportMortgages =
          p.can_import_mortgages !== undefined || p.canImportMortgages !== undefined
            ? Boolean(p.can_import_mortgages ?? p.canImportMortgages)
            : optimisticUpdatedUser.can_import_mortgages;
        const resolvedIsEmployee =
          p.is_employee !== undefined ? Boolean(p.is_employee) : nextIsEmployee;
        const resolvedEmployeeId =
          p.employee_id !== undefined ? p.employee_id : optimisticUpdatedUser.employeeId;

        authoritativeUser = {
          ...optimisticUpdatedUser,
          id: p.id || optimisticUpdatedUser.id,
          name: p.full_name || p.name || optimisticUpdatedUser.name,
          email: p.email || optimisticUpdatedUser.email,
          role: (res.profileUpdated ? rMeta.role : optimisticUpdatedUser.role) as any,
          roleId: res.profileUpdated ? rMeta.roleId : optimisticUpdatedUser.roleId,
          role_id: res.profileUpdated ? rMeta.roleId : optimisticUpdatedUser.roleId,
          ...(() => {
            const unifiedSyncedRoleTitle = resolveRoleDisplayTitle(
              res.profileUpdated ? rMeta.role : optimisticUpdatedUser.role,
              res.profileUpdated
                ? (effectiveReturnedRoleTitle || rMeta.roleTitle)
                : optimisticUpdatedUser.roleTitle,
              res.profileUpdated ? rMeta.roleId : optimisticUpdatedUser.roleId
            );
            return {
              roleTitle: unifiedSyncedRoleTitle,
              role_title: unifiedSyncedRoleTitle,
              jobTitle: unifiedSyncedRoleTitle,
              job_title: unifiedSyncedRoleTitle,
            };
          })(),
          branchId: res.profileUpdated ? bMeta.id : optimisticUpdatedUser.branchId,
          branchName: res.profileUpdated ? bMeta.name : optimisticUpdatedUser.branchName,
          isSuperAdmin: res.profileUpdated ? rMeta.isSuperAdmin : optimisticUpdatedUser.isSuperAdmin,
          isBranchAdmin: res.profileUpdated ? rMeta.isBranchAdmin : optimisticUpdatedUser.isBranchAdmin,
          can_import_mortgages: resolvedCanImportMortgages,
          canImportMortgages: resolvedCanImportMortgages,
          isSuspended:
            p.is_suspended !== undefined || p.isSuspended !== undefined
              ? Boolean(p.is_suspended ?? p.isSuspended)
              : optimisticIsSuspended,
          status:
            (p.is_suspended !== undefined || p.isSuspended !== undefined
              ? Boolean(p.is_suspended ?? p.isSuspended)
              : optimisticIsSuspended)
              ? 'Inactive'
              : 'Active',
          isActive: !(
            p.is_suspended !== undefined || p.isSuspended !== undefined
              ? Boolean(p.is_suspended ?? p.isSuspended)
              : optimisticIsSuspended
          ),
          is_active: !(
            p.is_suspended !== undefined || p.isSuspended !== undefined
              ? Boolean(p.is_suspended ?? p.isSuspended)
              : optimisticIsSuspended
          ),
          isEmployee: resolvedIsEmployee,
          is_employee: resolvedIsEmployee,
          hasUserAccount: true,
          has_user_account: true,
          isSystemUser: true,
          is_system_user: true,
          employeeId: resolvedEmployeeId,
          employee_id: resolvedEmployeeId,
          canApproveLeave:
            p.can_approve_leave !== undefined || p.canApproveLeave !== undefined
              ? Boolean(p.can_approve_leave ?? p.canApproveLeave)
              : optimisticUpdatedUser.canApproveLeave,
          can_approve_leave:
            p.can_approve_leave !== undefined || p.canApproveLeave !== undefined
              ? Boolean(p.can_approve_leave ?? p.canApproveLeave)
              : optimisticUpdatedUser.can_approve_leave,
          isLevel1Approver:
            p.is_level1_approver !== undefined
              ? Boolean(p.is_level1_approver)
              : optimisticUpdatedUser.isLevel1Approver,
          is_level1_approver:
            p.is_level1_approver !== undefined
              ? Boolean(p.is_level1_approver)
              : optimisticUpdatedUser.isLevel1Approver,
          isLevel2Approver:
            p.is_level2_approver !== undefined
              ? Boolean(p.is_level2_approver)
              : optimisticUpdatedUser.isLevel2Approver,
          is_level2_approver:
            p.is_level2_approver !== undefined
              ? Boolean(p.is_level2_approver)
              : optimisticUpdatedUser.isLevel2Approver,
          isFinalApprover:
            p.is_final_approver !== undefined
              ? Boolean(p.is_final_approver)
              : optimisticUpdatedUser.isFinalApprover,
          is_final_approver:
            p.is_final_approver !== undefined
              ? Boolean(p.is_final_approver)
              : optimisticUpdatedUser.isFinalApprover,
          updatedAt: nowIso,
        };

        setCurrentUser((current) => {
          if (current.id === userId || (current.email && authoritativeUser.email && current.email.toLowerCase() === authoritativeUser.email.toLowerCase())) {
            cacheUserProfile(authoritativeUser);
            if (!canUserViewAllBranches(authoritativeUser)) {
              setSelectedBranchFilter(authoritativeUser.branchId);
            }
            return authoritativeUser;
          }
          return current;
        });
      }

      if (!res.success) {
        // Revert optimistic local state if update strictly failed
        setAvailableUsers((prev) => {
          const reverted = prev.map((u) =>
            u.id === userId || (u.email && target.email && u.email.toLowerCase() === target.email.toLowerCase())
              ? target
              : u
          );
          try {
            localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(reverted));
          } catch (e) {}
          return reverted;
        });
        if (isSelfTarget) {
          setCurrentUser(target);
          cacheUserProfile(target);
        }
        return { success: false, error: res.error || 'Could not save staff changes to database.' };
      }

      // Guarantee authoritative updated user state cannot be reverted by any stale cloud/cache row
      setAvailableUsers((prev) => {
        const pinned = prev.map((u) => {
          const isMatch =
            u.id === userId ||
            u.id === authoritativeUser.id ||
            (u.email && cleanUpdatedEmail && u.email.toLowerCase() === cleanUpdatedEmail);
          if (!isMatch) return u;
          return {
            ...u,
            ...authoritativeUser,
          };
        });
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(pinned));
        } catch (e) {}
        return pinned;
      });

      setCurrentUser((current) => {
        const isMatch =
          current.id === userId ||
          current.id === authoritativeUser.id ||
          (current.email && cleanUpdatedEmail && current.email.toLowerCase() === cleanUpdatedEmail);
        if (!isMatch) return current;
        cacheUserProfile(authoritativeUser);
        if (!canUserViewAllBranches(authoritativeUser)) {
          setSelectedBranchFilter(authoritativeUser.branchId);
        }
        return authoritativeUser;
      });

      // Non-blocking background refresh so save finishes immediately
      void refreshStaffFromSupabase(true);

      return { success: true, warning: res.warning };
    } catch (err: any) {
      console.error('Supabase staff update failed:', err);
      await refreshStaffFromSupabase();
      return { success: false, error: err?.message || 'Database update failed' };
    }
  };

  // User password change (e.g., during mandatory first-time login or profile update)
  const updateUserPassword = async (
    userId: string,
    newPass: string,
    oldPassword?: string
  ): Promise<{ success: boolean; error?: string }> => {
    const cleanPass = String(newPass || '').trim();
    const cleanOldPass = String(oldPassword || '').trim();
    if (!cleanPass || cleanPass.length < 8) {
      return { success: false, error: 'Password must be at least 8 characters long.' };
    }
    if (cleanOldPass && cleanPass === cleanOldPass) {
      return {
        success: false,
        error: 'New password must be different from your current / temporary password.',
      };
    }

    const target =
      availableUsers.find((u) => u.id === userId || u.userId === userId) ||
      (currentUser.id === userId || pb.authStore.record?.id === userId ? currentUser : undefined);
    const rawTargetEmail = String(target?.email || pb.authStore.record?.email || currentUser.email || '').trim();
    const targetEmail = rawTargetEmail.toLowerCase();
    const isSelf = Boolean(
      (pb.authStore.record?.id && pb.authStore.record.id === userId) ||
        (currentUser.id && currentUser.id === userId) ||
        (targetEmail && currentUser.email?.toLowerCase() === targetEmail)
    );

    let updateRes = await SupabaseService.updateStaff(userId, {
      previousEmail: targetEmail || undefined,
      password: cleanPass,
      ...(cleanOldPass ? ({ oldPassword: cleanOldPass } as any) : {}),
      mustChangePassword: false,
    });

    let serverReturnedToken = false;
    if (!updateRes.success && (pb.authStore.token || (isSelf && targetEmail && cleanOldPass))) {
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (pb.authStore.token) {
          headers.Authorization = `Bearer ${pb.authStore.token}`;
        }
        const proxyRes = await fetch('/api/auth/update-password', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            userId,
            email: targetEmail || undefined,
            password: cleanPass,
            ...(cleanOldPass ? { oldPassword: cleanOldPass } : {}),
          }),
        });
        const proxyJson = await proxyRes.json().catch(() => null);
        if (proxyRes.ok && proxyJson?.success) {
          updateRes = { success: true };
          if (isSelf && proxyJson.token && proxyJson.record) {
            pb.authStore.save(String(proxyJson.token), proxyJson.record);
            serverReturnedToken = true;
          }
        } else if (proxyJson?.error) {
          updateRes = { success: false, error: String(proxyJson.error) };
        }
      } catch {
        // retain updateRes error
      }
    }

    if (!updateRes.success) {
      return {
        success: false,
        error: updateRes.error || 'Failed to update password.',
      };
    }

    // Changing a password rotates the session token and invalidates the old token;
    // immediately re-authenticate self so subsequent requests and reloads stay authenticated.
    if (isSelf && targetEmail) {
      let refreshedRecord: any = serverReturnedToken ? pb.authStore.record : null;
      if (!refreshedRecord) {
        const emailCandidates = Array.from(new Set([targetEmail, rawTargetEmail].filter(Boolean)));
        for (const candidateEmail of emailCandidates) {
          try {
            const reauth = await pb.collection('users').authWithPassword(candidateEmail, cleanPass);
            if (reauth?.record) {
              refreshedRecord = reauth.record;
              break;
            }
          } catch {
            // try next candidate or server proxy fallback
          }
        }
      }
      if (!refreshedRecord) {
        try {
          const loginRes = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: targetEmail, password: cleanPass }),
          });
          const loginJson = await loginRes.json().catch(() => null);
          if (loginRes.ok && loginJson?.success && loginJson.token && (loginJson.record || loginJson.profile)) {
            refreshedRecord = loginJson.record || loginJson.profile;
            pb.authStore.save(String(loginJson.token), refreshedRecord);
          }
        } catch {
          // ignore reauth proxy error
        }
      }

      if (refreshedRecord?.id && Boolean(refreshedRecord.must_change_password ?? refreshedRecord.mustChangePassword)) {
        try {
          const patched = await pb.collection('users').update(String(refreshedRecord.id), {
            must_change_password: false,
          });
          if (patched && pb.authStore.token) {
            pb.authStore.save(pb.authStore.token, patched);
          }
        } catch {
          // ignore if already cleared server-side
        }
      }
    }

    if (isSelf) {
      setCurrentUser((prev) => {
        const updated: User = {
          ...prev,
          mustChangePassword: false,
          temporaryPassword: undefined,
        };
        cacheUserProfile(updated);
        return updated;
      });
    }

    setAvailableUsers((prev) => {
      const next = prev.map((u) => {
        if (u.id === userId || (targetEmail && u.email?.toLowerCase() === targetEmail)) {
          const updated: User = {
            ...u,
            mustChangePassword: false,
            temporaryPassword: undefined,
          };
          return updated;
        }
        return u;
      });
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(next));
      } catch {}
      return next;
    });

    await refreshStaffFromSupabase(true);
    return { success: true };
  };

  const toggleSuspendUser = async (
    userId: string,
    reason?: string
  ): Promise<{ success: boolean; error?: string }> => {
    if (!userPermissions.canManageUsers) {
      return { success: false, error: 'Restricted: Super Admin authorization required.' };
    }
    if (userId === currentUser.id) {
      return { success: false, error: 'You cannot suspend your own active session.' };
    }

    const target = availableUsers.find((u) => u.id === userId || u.userId === userId);
    if (!target) {
      return { success: false, error: 'User account not found.' };
    }
    if (target.email?.trim().toLowerCase() === 'infosightug@gmail.com' || target.id === 'user-admin') {
      return { success: false, error: 'The primary Firm Owner account cannot be suspended.' };
    }

    const willSuspend = !target.isSuspended;
    const cleanReason = willSuspend ? (reason?.trim() || 'Account suspended by Super Admin') : undefined;
    const nowIso = new Date().toISOString();

    setAvailableUsers((prev) => {
      const next = prev.map((u) => {
        if (u.id !== userId && u.userId !== userId) return u;
        return {
          ...u,
          isSuspended: willSuspend,
          is_suspended: willSuspend,
          status: willSuspend ? 'Inactive' : 'Active',
          isActive: !willSuspend,
          is_active: !willSuspend,
          suspendedReason: cleanReason,
          suspended_reason: cleanReason,
          updatedAt: nowIso,
        };
      });
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(next));
      } catch {}
      return next;
    });

    try {
      const res = await SupabaseService.updateStaff(target.id || userId, {
        email: target.email,
        employeeId: target.employeeId ?? target.employee_id ?? undefined,
        isSuspended: willSuspend,
        suspendedReason: willSuspend ? cleanReason : ('' as any),
      });

      if (!res.success) {
        setAvailableUsers((prev) => {
          const reverted = prev.map((u) =>
            u.id === userId || u.userId === userId || u.id === target.id ? target : u
          );
          try {
            localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(reverted));
          } catch {}
          return reverted;
        });
        return {
          success: false,
          error: res.error || 'Could not update account suspension status.',
        };
      }

      setAvailableUsers((prev) => {
        const pinned = prev.map((u) => {
          if (u.id !== userId && u.userId !== userId && u.id !== target.id) return u;
          return {
            ...u,
            isSuspended: willSuspend,
            is_suspended: willSuspend,
            status: willSuspend ? 'Inactive' : 'Active',
            isActive: !willSuspend,
            is_active: !willSuspend,
            suspendedReason: cleanReason,
            suspended_reason: cleanReason,
            updatedAt: nowIso,
          };
        });
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(pinned));
        } catch {}
        return pinned;
      });

      void refreshStaffFromSupabase(true);
      return { success: true };
    } catch (e: any) {
      setAvailableUsers((prev) => {
        const reverted = prev.map((u) =>
          u.id === userId || u.userId === userId || u.id === target.id ? target : u
        );
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(reverted));
        } catch {}
        return reverted;
      });
      return {
        success: false,
        error: e?.message || 'Could not update account suspension status.',
      };
    }
  };

  // Real asynchronous staff delete query in PocketBase + central server store
  const deleteUser = async (userId: string): Promise<boolean> => {
    if (!isOnlySuperAdmin(getEffectiveUser(currentUser)) || !userPermissions.canManageUsers) return false;
    if (userId === currentUser.id) return false;

    const target = availableUsers.find((u) => u.id === userId || u.userId === userId);
    const targetEmailLower = String(target?.email || '').trim().toLowerCase();
    if (targetEmailLower === 'infosightug@gmail.com' || userId === 'user-admin') return false;

    // 1. Optimistic removal from local state + persistent caches (users + branch staff lists)
    const targetEmployeeId = target?.employeeId || (target as any)?.employee_id || null;
    const matchDeletedIds = new Set(
      [userId, target?.id, target?.userId, targetEmployeeId]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    );
    setAvailableUsers((prev) => {
      const next = prev.filter((u) => {
        const ids = [u.id, u.userId, u.employeeId].map((v) => String(v || '').trim()).filter(Boolean);
        if (ids.some((id) => matchDeletedIds.has(id))) return false;
        if (targetEmailLower && u.email?.trim().toLowerCase() === targetEmailLower) return false;
        return true;
      });
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(next));
      } catch {}
      return next;
    });
    setBranches((prev) => {
      const next = prev.map((b) =>
        Array.isArray(b.staff)
          ? {
              ...b,
              staff: b.staff.filter((s) => {
                const sIds = [s.id, s.employeeId].map((v) => String(v || '').trim()).filter(Boolean);
                if (sIds.some((id) => matchDeletedIds.has(id))) return false;
                if (targetEmailLower && s.email?.trim().toLowerCase() === targetEmailLower) return false;
                return true;
              }),
            }
          : b
      );
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_BRANCHES, JSON.stringify(next));
      } catch {}
      return next;
    });

    // 2. Perform real asynchronous cascade delete in PocketBase (`users` + `employees`) + server DB
    const restoreTargetUser = () => {
      if (!target) return;
      setAvailableUsers((prev) => {
        const exists = prev.some((u) => u.id === target.id);
        const restored = exists ? prev : [target, ...prev];
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY_USERS, JSON.stringify(restored));
        } catch {}
        return restored;
      });
    };

    try {
      const delRes = await SupabaseService.deleteStaffWithResult(
        target?.userId || target?.id || userId,
        target?.email,
        targetEmployeeId
      );
      if (!delRes.success) {
        restoreTargetUser();
        throw new Error(delRes.error || 'User account deletion was rejected.');
      }
      await refreshStaffFromSupabase(true);
      return true;
    } catch (err) {
      console.error('Delete staff error:', err);
      restoreTargetUser();
      await refreshStaffFromSupabase(true);
      throw err;
    }
  };

  // Branch Management Methods (Super Admin: Add, Update, Delete)
  const addBranch = (branchData: Partial<Branch>) => {
    if (!userPermissions.canManageBranches) return;
    const city = branchData.city?.trim() || 'Regional';
    const newBranch: Branch = {
      id: branchData.id?.trim() || `br-${Date.now()}-${city.toLowerCase().replace(/[\s\W]+/g, '')}`,
      name: branchData.name?.trim() || `${city} Regional Office`,
      city: city,
      address: branchData.address?.trim() || `Plot 14 Main Street, ${city}`,
      isHeadquarters: Boolean(branchData.isHeadquarters),
      teamLead: branchData.teamLead?.trim() || `${city} Team Lead`,
      officeAdmin: branchData.officeAdmin?.trim() || 'Office Administrator',
      clerk: branchData.clerk?.trim() || 'Court Registry Clerk',
      lawyersCount: Number(branchData.lawyersCount) || 3,
      phone: branchData.phone?.trim() || '+256 414 000 000',
      caseCount: 0,
      syncStatus: 'synced',
      lastSyncTime: 'Just now',
      latencyMs: 22,
      staff: [],
    };
    setBranches((prev) => [...prev, newBranch]);
    if (isSupabaseConfigured) {
      void SupabaseService.upsertBranch(newBranch).catch(() => {});
    }
    setSyncLogs((prev) => [
      {
        id: `sync-branch-add-${Date.now()}`,
        timestamp: new Date().toISOString(),
        branchId: newBranch.id,
        branchName: newBranch.name,
        action: `Branch Registered: ${newBranch.name}`,
        recordsSynced: 1,
        status: 'SUCCESS',
        latencyMs: 18,
        details: `Added ${newBranch.name} (${newBranch.city}) to branch directory and synced with the central database.`,
      },
      ...prev.slice(0, 30),
    ]);
  };

  const updateBranch = (branchId: string, updates: Partial<Branch>) => {
    if (!userPermissions.canManageBranches) return;
    let updatedBranchSnapshot: Branch | null = null;
    setBranches((prev) =>
      prev.map((b) => {
        if (b.id !== branchId) return b;
        updatedBranchSnapshot = { ...b, ...updates, lastSyncTime: 'Just now' };
        return updatedBranchSnapshot;
      })
    );
    if (updatedBranchSnapshot && isSupabaseConfigured) {
      void SupabaseService.upsertBranch(updatedBranchSnapshot).catch(() => {});
    }
  };

  const deleteBranch = (branchId: string): boolean => {
    if (!userPermissions.canManageBranches) return false;
    const target = branches.find((b) => b.id === branchId);
    if (!target || target.isHeadquarters) return false;
    setBranches((prev) => prev.filter((b) => b.id !== branchId));
    if (isSupabaseConfigured) {
      void SupabaseService.deleteBranch(branchId).catch(() => {});
    }
    setSyncLogs((prev) => [
      {
        id: `sync-branch-del-${Date.now()}`,
        timestamp: new Date().toISOString(),
        branchId: target.id,
        branchName: target.name,
        action: `Branch Removed: ${target.name}`,
        recordsSynced: 1,
        status: 'SUCCESS',
        latencyMs: 16,
        details: `Removed ${target.name} from branch directory.`,
      },
      ...prev.slice(0, 30),
    ]);
    return true;
  };

  // Filtered cases calculation - memoized to avoid re-scanning all cases on unrelated navigation/modal updates
  const filteredCases = useMemo(() => {
    const isAllBranchValue = (val?: string | null): boolean => {
      const normalized = String(val || '').trim().toLowerCase();
      return (
        !normalized ||
        normalized === 'all' ||
        normalized === 'all branches' ||
        normalized === 'all firm branches' ||
        normalized === '(all firm branches)'
      );
    };
    const rawFilterBranchId = userPermissions.canViewAllBranches
      ? selectedBranchFilter
      : currentUser.branchId || resolveBranchId(undefined, currentUser.branchName);
    const filterBranchId =
      rawFilterBranchId && !isAllBranchValue(rawFilterBranchId)
        ? resolveBranchId(rawFilterBranchId)
        : 'all';
    const lawyerLower = selectedLawyerFilter !== 'all' ? selectedLawyerFilter.toLowerCase().trim() : '';
    const q = searchQuery.trim().toLowerCase();

    return cases.filter((c) => {
      if (selectedCaseStaffFilter) {
        if (!caseMatchesStaffMember(c, selectedCaseStaffFilter)) {
          return false;
        }
        // When explicitly scoped to a staff member, honor explicit branch dropdown selection if chosen
        if (selectedBranchFilter && !isAllBranchValue(selectedBranchFilter)) {
          const normalizedSelectedBranch = resolveBranchId(selectedBranchFilter);
          const caseResolvedBranchId = resolveBranchId(c.branchId, c.branchName || c.branch);
          if (caseResolvedBranchId !== normalizedSelectedBranch) {
            return false;
          }
        }
      } else {
        if (filterBranchId !== 'all') {
          const caseResolvedBranchId = resolveBranchId(c.branchId, c.branchName || c.branch);
          if (caseResolvedBranchId !== filterBranchId) {
            return false;
          }
        }

        if (lawyerLower) {
          if (!caseMatchesStaffMember(c, { name: selectedLawyerFilter })) {
            return false;
          }
        }
      }

      if (q) {
        const matchFileNo = (c.case_number || c.suitNumber || '').toLowerCase().includes(q);
        const matchSuitNo = (c.suit_no || '').toLowerCase().includes(q);
        const matchFirmRef = (c.firmRefNumber || '').toLowerCase().includes(q);
        const matchTitle = (c.title || (c as any).case_title || '').toLowerCase().includes(q);
        const matchClient = (c.clientName || (c as any).client || (c as any).client_name || '').toLowerCase().includes(q);
        const matchLawyer = extractCaseAdvocateNames(c).some((name) =>
          name.toLowerCase().includes(q)
        );
        const matchBranch = (c.branchName || (c as any).branch || '').toLowerCase().includes(q);
        const statusLower = (c.status || '').toLowerCase();
        const matchStatus =
          statusLower.includes(q) ||
          (q === 'closed' &&
            (statusLower === 'archived' ||
              statusLower.includes('concluded') ||
              statusLower.includes('disposed') ||
              !!c.year_of_closure));
        const matchCourt =
          (c.court || '').toLowerCase().includes(q) || (c.courtStation || '').toLowerCase().includes(q);
        const matchJudge = (c.presidingJudge || '').toLowerCase().includes(q);
        const matchParty = (c.parties || []).some((p) => p.name.toLowerCase().includes(q));
        const matchOpposing =
          (c.opposingFirm || '').toLowerCase().includes(q) || (c.opposingCounsel || '').toLowerCase().includes(q);

        return (
          matchFileNo ||
          matchSuitNo ||
          matchFirmRef ||
          matchTitle ||
          matchClient ||
          matchLawyer ||
          matchBranch ||
          matchStatus ||
          matchCourt ||
          matchJudge ||
          matchParty ||
          matchOpposing
        );
      }
      return true;
    });
  }, [
    cases,
    userPermissions.canViewAllBranches,
    selectedBranchFilter,
    currentUser.branchId,
    currentUser.branchName,
    selectedLawyerFilter,
    selectedCaseStaffFilter,
    searchQuery,
  ]);

  // Push any locally cached cases (case-...) up to PocketBase
  const syncPendingCasesToCloud = async (): Promise<{ synced: number; failed: number; error?: string }> => {
    const pending = cases.filter((c) => c?.id && String(c.id).startsWith('case-'));
    if (pending.length === 0) {
      return { synced: 0, failed: 0 };
    }
    try {
      const res = await SupabaseService.bulkInsertCases(pending, 25);
      if (!res.success && res.insertedCount === 0) {
        return {
          synced: 0,
          failed: pending.length,
          error: res.errors?.[0]?.message || 'Cloud sync failed.',
        };
      }
      await fetchFreshDataFromSupabase();
      return { synced: res.insertedCount, failed: Math.max(0, pending.length - res.insertedCount) };
    } catch (err: any) {
      return { synced: 0, failed: pending.length, error: err?.message || 'Cloud sync failed.' };
    }
  };

  // Manual Trigger Sync with PocketBase
  const triggerManualSync = async (targetBranchId?: string) => {
    setIsSyncing(true);
    const branchName = targetBranchId
      ? branches.find((b) => b.id === targetBranchId)?.name || 'Branch'
      : 'All Branches (Enterprise Replication)';

    try {
      await fetchFreshDataFromSupabase();
      if (isSupabaseConfigured) {
        const branchesToSync = targetBranchId
          ? branches.filter((b) => b.id === targetBranchId)
          : branches;
        await SupabaseService.seedOrSyncBranches({
          branchesToSync: branchesToSync.map((b) => ({
            ...b,
            syncStatus: 'synced',
            lastSyncTime: 'Just now',
          })),
          updateExisting: true,
          force: true,
        });
      }
    } catch (syncErr) {
      console.warn('Manual PocketBase sync notice:', syncErr);
    }

    const newLog: SyncLog = {
      id: `sync-${Date.now()}`,
      timestamp: new Date().toISOString(),
      branchId: targetBranchId || 'all',
      branchName: branchName,
      action: targetBranchId ? `Manual Branch Sync: ${branchName}` : 'Enterprise Multi-Branch Sync',
      recordsSynced: cases.length + hearings.length + documents.length,
      status: 'SUCCESS',
      latencyMs: Math.floor(Math.random() * 20) + 12,
      details: `Synchronized ${cases.length} case records and ${hearings.length} court cause items across Kampala HQ and regional branches.`,
    };

    setSyncLogs((prev) => [newLog, ...prev.slice(0, 30)]);
    setLastGlobalSync('Just now');
    setIsSyncing(false);

    // Update branch latency
    setBranches((prev) =>
      prev.map((b) => ({
        ...b,
        lastSyncTime: 'Just now',
        syncStatus: 'synced',
        latencyMs: Math.floor(Math.random() * 15) + 12,
      }))
    );
  };

  // Add Case - Permanently writes to Supabase
  const addCase = async (caseData: any): Promise<CaseItem | null> => {
    const effectiveUser = getEffectiveUser(currentUser);
    if (isManagingPartnerUser(effectiveUser) || !userPermissions.canCreateCases) {
      showCleanMessage(
        'Read-Only Case Access: Managing Partner can view all cases, add case notes, and export case lists, but cannot create new cases.',
        'warning'
      );
      return null;
    }
    const isAdminOrLawyer = isUserAdmin(effectiveUser) || isUserLawyer(effectiveUser);
    const requestedBranchId = caseData.branchId || caseData.branch_id || '';
    const requestedBranchName = caseData.branch || caseData.branchName || caseData.branch_name || '';

    if (!isAdminOrLawyer && (requestedBranchId || requestedBranchName)) {
      const allowed = canUserModifyCase(effectiveUser, {
        branchId: requestedBranchId,
        branchName: requestedBranchName,
      });
      if (!allowed) {
        showCleanMessage(
          `Permission Denied: You can only add cases belonging to your assigned branch (${effectiveUser.branchName || 'your station'}).`,
          'warning'
        );
        return null;
      }
    }

    // Resolve branch: Super Admin & Admin can assign any branch or default to Kampala Central (Head Office)
    const targetBranchId = !isAdminOrLawyer
      ? (effectiveUser.branchId || 'kla-hq')
      : (requestedBranchId || effectiveUser.branchId || 'kla-hq');

    const branch =
      branches.find((b) => b.id === targetBranchId) ||
      branches.find(
        (b) =>
          b.id === caseData.branchId ||
          b.name === caseData.branch ||
          b.name === caseData.branchName ||
          b.city.toLowerCase() === (caseData.branch || '').toLowerCase()
      ) ||
      branches.find((b) => b.id === 'kla-hq' || b.isHeadquarters) ||
      branches[0];

    if (!branch || !String(branch.id || '').trim() || !String(branch.name || '').trim()) {
      showCleanMessage(
        'Active Branch Required: Cannot create a case because no active branch station is configured.',
        'error'
      );
      return null;
    }

    const branchCode = (branch.city || 'KLA').substring(0, 3).toUpperCase();
    const caseNumber = cleanCaseNumber(caseData.case_number || caseData.suitNumber || '');
    const clientTitle = caseData.client?.trim() || caseData.clientName?.trim() || 'Client';
    const caseTitle = caseData.title?.trim() || `${clientTitle} Matter`;
    const hearingDate = caseData.hearing_date || caseData.nextHearingDate || undefined;
    const initialLocation = caseData.file_location || `${branch.city.toUpperCase()} OFFICE / REGISTRY`;

    const initialMovement: FileMovementRecord = {
      id: `fmov-${Date.now()}`,
      timestamp: new Date().toISOString(),
      fromLocation: 'Client Instructions',
      toLocation: initialLocation,
      movedBy: currentUser.name,
      reason: 'Physical file created and registered in branch cabinet',
      status: 'At Registry',
    };

    const initialNotes: ProgressiveNote[] = caseData.notes?.trim()
      ? [
          {
            id: `pnote-${Date.now()}`,
            timestamp: new Date().toISOString(),
            author: currentUser.name,
            authorRole: currentUser.roleTitle,
            category: 'General',
            content: caseData.notes.trim(),
          },
        ]
      : [];

    const newCase: CaseItem = {
      id: `case-${Date.now()}`,
      suitNumber: caseNumber,
      case_number: caseNumber,
      firmRefNumber: cleanCaseNumber(caseData.firmRefNumber || ''),
      title: caseTitle,
      court: caseData.court?.trim() || 'High Court of Uganda',
      division: caseData.division || (caseData.case_type ? `${caseData.case_type} Division` : 'High Court (Civil Division)'),
      presidingJudge: caseData.presidingJudge || '',
      courtStation: caseData.courtStation || (caseData.district ? `${caseData.district} Court` : `${branch.city} Court`),
      district: caseData.district || branch.city,
      stage: caseData.stage || 'Pleadings & Defense',
      priority: caseData.priority || 'Standard',
      branchId: branch.id,
      branchName: branch.name,
      branch: branch.name,
      client: clientTitle,
      case_type: caseData.case_type || 'Civil',
      date_of_instructions: caseData.date_of_instructions || caseData.filingDate || new Date().toISOString().split('T')[0],
      subject_matter: caseData.subject_matter || caseData.briefSummary || '',
      notes: caseData.notes || '',
      hearing_date: hearingDate,
      target: caseData.target || '',
      file_location: initialLocation,
      year_of_closure: caseData.year_of_closure || null,
      closure_reason:
        String(caseData.status || 'Active').trim().toLowerCase() === 'closed'
          ? String((caseData as any).closure_reason || '').trim()
          : '',
      billing_status: caseData.billing_status || '',
      payment_status: caseData.payment_status || '',
      verdict: caseData.verdict || '',
      ...(() => {
        const normalizedAdvocates = extractCaseAdvocateNames(caseData);
        const finalAdvocates =
          normalizedAdvocates.length > 0
            ? normalizedAdvocates
            : [currentUser.name].filter(Boolean);
        const finalAdvocateIds = extractCaseAdvocateIds(caseData);
        const primaryId =
          caseData.person_in_conduct_id ??
          caseData.employee_id ??
          caseData.lead_advocate_id ??
          finalAdvocateIds[0] ??
          null;
        return {
          person_in_conduct: finalAdvocates.join(', '),
          persons_in_conduct: finalAdvocates,
          person_in_conduct_id: primaryId,
          person_in_conduct_ids:
            finalAdvocateIds.length > 0
              ? finalAdvocateIds
              : primaryId
              ? [primaryId]
              : [],
          employee_id: primaryId,
          lead_advocate_id: primaryId,
          leadAdvocate: finalAdvocates[0] || currentUser.name,
          assistingAdvocates: finalAdvocates.slice(1),
        };
      })(),
      parties: caseData.parties || [
        { name: clientTitle, type: 'Plaintiff / Claimant', representedByFirm: true },
        { name: caseData.opposingParty || 'Opposing Party', type: 'Defendant / Respondent', representedByFirm: false }
      ],
      opposingFirm: caseData.opposingFirm || '',
      opposingCounsel: caseData.opposingCounsel || '',
      claimValueUGX: Number(caseData.claimValueUGX) || 0,
      claimValueUSD: caseData.claimValueUSD ? Number(caseData.claimValueUSD) : 0,
      filingDate: caseData.date_of_instructions || caseData.filingDate || new Date().toISOString().split('T')[0],
      nextHearingDate: hearingDate,
      nextHearingPurpose: caseData.nextHearingPurpose || 'Hearing',
      syncedAcrossBranches: true,
      briefSummary: caseData.subject_matter || caseData.briefSummary || '',
      reliefsSought: caseData.reliefsSought?.length ? caseData.reliefsSought : [],
      documentsCount: 0,
      lastUpdated: new Date().toISOString(),
      status: (caseData.status || 'Active') as any,
      suit_no: caseData.suit_no || (caseData as any).suit_number || '',
      fileMovementHistory: caseData.fileMovementHistory || [initialMovement],
      progressiveNotes: caseData.progressiveNotes || initialNotes,
    };

    // Persist to PocketBase `cases` collection (with /api/cases fallback if needed)
    let savedCase: CaseItem = newCase;
    try {
      const { id: _tempId, ...casePayloadWithoutTempId } = newCase;
      const inserted = await SupabaseService.insertCase({
        ...casePayloadWithoutTempId,
        ...(caseData.id && !String(caseData.id).startsWith('case-') ? { id: caseData.id } : {}),
      });
      if (!inserted) {
        throw new Error('Failed to save case to database.');
      }

      savedCase = {
        ...newCase,
        ...inserted,
        progressiveNotes: inserted.progressiveNotes?.length ? inserted.progressiveNotes : newCase.progressiveNotes,
        fileMovementHistory: inserted.fileMovementHistory?.length ? inserted.fileMovementHistory : newCase.fileMovementHistory,
        transferHistory: inserted.transferHistory?.length ? inserted.transferHistory : newCase.transferHistory,
      };
      setIsServerConnected(true);
    } catch (err: any) {
      const errMsg = err?.message || 'Failed to save case to database.';
      showCleanMessage(`Case save error: ${errMsg}`, 'error');
      throw new Error(errMsg);
    }

    setCases((prev) => {
      const nextList = [savedCase, ...prev.filter((c) => c.id !== savedCase.id)];
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(nextList));
      } catch (e) {}
      return nextList;
    });
    broadcastCasesSync();

    // If hearing date was provided, auto-create hearing in diary
    if (hearingDate) {
      const hearing: CourtHearing = {
        id: `hear-${Date.now()}`,
        caseId: savedCase.id,
        suitNumber: savedCase.suitNumber,
        caseTitle: savedCase.title,
        hearingDate,
        hearingTime: caseData.nextHearingTime || '09:30 AM',
        courtName: savedCase.court,
        division: savedCase.division,
        courtRoom: 'Chamber / Court Hall',
        presidingJudge: savedCase.presidingJudge,
        hearingPurpose: caseData.nextHearingPurpose || 'Hearing / Scheduling',
        leadCounsel: savedCase.leadAdvocate,
        assignedAdvocates: extractCaseAdvocateNames(savedCase).length > 0
          ? extractCaseAdvocateNames(savedCase)
          : [savedCase.leadAdvocate].filter(Boolean),
        status: 'Scheduled',
        branchId: savedCase.branchId,
      };
      setHearings((prev) => [hearing, ...prev]);
      if (isSupabaseConfigured) {
        SupabaseService.upsertHearing(hearing).catch(() => {});
      }
    }

    // Add sync log
    const syncLog: SyncLog = {
      id: `sync-${Date.now()}`,
      timestamp: new Date().toISOString(),
      branchId: branch.id,
      branchName: branch.name,
      action: `New Case Registered: ${savedCase.suitNumber}`,
      recordsSynced: 1,
      status: 'SUCCESS',
      latencyMs: 16,
      details: `Matter "${savedCase.title}" permanently written to Supabase cases table.`,
    };
    setSyncLogs((prev) => [syncLog, ...prev]);

    // Permanently record INSERT in dedicated 'audit_logs' table in Supabase
    if (isSupabaseConfigured) {
      SupabaseService.logAudit({
        case_id: savedCase.id,
        case_number: savedCase.suitNumber,
        action: 'INSERT',
        performed_by: currentUser.id,
        user_email: currentUser.email,
        user_role: currentUser.role,
        branch: savedCase.branchName || currentUser.branchName,
        changes: {
          title: savedCase.title,
          client: savedCase.client,
          court: savedCase.court,
          division: savedCase.division,
          stage: savedCase.stage,
          status: savedCase.status,
          leadAdvocate: savedCase.leadAdvocate,
        },
      }).then(() => refreshAuditLogs()).catch(() => {});
    }

    return savedCase;
  };

  // Update Case Details - Permanently writes to PocketBase & syncs state
  const updateCase = async (caseId: string, updatedData: Partial<CaseItem>): Promise<CaseItem | null> => {
    const effectiveUser = getEffectiveUser(currentUser);
    const safeUpdates: Partial<CaseItem> = { ...updatedData };
    const isMp = isManagingPartnerUser(effectiveUser);
    const isNoteOnlyUpdate = isProgressiveNotesOnlyCaseUpdate(safeUpdates as any);
    const isKampalaAdmin = isKampalaCaseEditAdminUser(effectiveUser);
    const allowMpNoteBypass = isMp && isNoteOnlyUpdate;

    // Enforce strict branch-level isolation: Super Admins and global Admins exempt;
    // Firm administrators (Janet, Barbara, Managing Partner) strictly Kampala-only for edits/updates;
    // Finance Assistants & branch staff restricted to own branch
    const existing = cases.find((c) => c.id === caseId);
    const resolvedBaseForAuth = existing || (selectedCase && selectedCase.id === caseId ? selectedCase : undefined);
    if (!allowMpNoteBypass && resolvedBaseForAuth && !canUserModifyCase(effectiveUser, resolvedBaseForAuth)) {
      showCleanMessage(
        isKampalaAdmin
          ? 'View-Only Access: You can only edit or update cases belonging to the Kampala branch.'
          : `View-Only Access: You can only edit cases belonging to your assigned branch (${effectiveUser.branchName || 'your station'}).`,
        'warning'
      );
      return null;
    }
    const updatesHaveBranch = Boolean(
      safeUpdates.branchId ||
        (safeUpdates as any).branch_id ||
        safeUpdates.branchName ||
        (safeUpdates as any).branch_name ||
        (safeUpdates as any).branch ||
        (safeUpdates as any).assigned_branch
    );
    if (!allowMpNoteBypass && isKampalaAdmin && updatesHaveBranch && !isKampalaBranch(safeUpdates as any)) {
      showCleanMessage(
        'Permission Denied: You can only edit or update cases belonging to the Kampala branch.',
        'warning'
      );
      return null;
    }
    if (
      !allowMpNoteBypass &&
      !isKampalaAdmin &&
      !isUserAdmin(effectiveUser) &&
      (safeUpdates.branchId || safeUpdates.branchName || (safeUpdates as any).branch) &&
      !canUserModifyCase(effectiveUser, {
        branchId: safeUpdates.branchId,
        branchName: safeUpdates.branch || safeUpdates.branchName,
      })
    ) {
      // Branch staff and Admin & Finance Assistants cannot reassign case to another branch
      showCleanMessage(
        `Permission Notice: Only Administrators can transfer or reassign a file outside ${effectiveUser.branchName || 'your assigned branch'}.`,
        'warning'
      );
      delete safeUpdates.branchId;
      delete safeUpdates.branchName;
      delete (safeUpdates as any).branch;
      delete (safeUpdates as any).branch_id;
      delete (safeUpdates as any).branch_name;
      delete (safeUpdates as any).assigned_branch;
    }

    const branchObj = safeUpdates.branchId
      ? branches.find((b) => b.id === safeUpdates.branchId)
      : safeUpdates.branch || safeUpdates.branchName
      ? branches.find((b) => b.name === (safeUpdates.branch || safeUpdates.branchName))
      : undefined;

    if (branchObj) {
      safeUpdates.branchId = branchObj.id;
      (safeUpdates as any).branch_id = branchObj.id;
      safeUpdates.branchName = branchObj.name;
      (safeUpdates as any).branch = branchObj.name;
      (safeUpdates as any).branch_name = branchObj.name;
    }

    const baseCase = existing || (selectedCase && selectedCase.id === caseId ? selectedCase : undefined);
    const nowIso = new Date().toISOString();

    const buildMergedCase = (base: CaseItem): CaseItem => {
      const updatedSuitNo =
        safeUpdates.case_number !== undefined
          ? cleanCaseNumber(safeUpdates.case_number)
          : safeUpdates.suitNumber !== undefined
          ? cleanCaseNumber(safeUpdates.suitNumber)
          : (safeUpdates as any).mk_case_no !== undefined
          ? cleanCaseNumber((safeUpdates as any).mk_case_no)
          : (safeUpdates as any).case_no !== undefined
          ? cleanCaseNumber((safeUpdates as any).case_no)
          : cleanCaseNumber(base.suitNumber || (base as any).case_no);

      const updatedFirmRef =
        safeUpdates.firmRefNumber !== undefined
          ? cleanCaseNumber(safeUpdates.firmRefNumber)
          : cleanCaseNumber(base.firmRefNumber);

      const updatedRegistrySuitNo =
        (safeUpdates as any).suit_no !== undefined
          ? (safeUpdates as any).suit_no
          : (safeUpdates as any).file_code !== undefined
          ? (safeUpdates as any).file_code
          : (base.suit_no ?? (base as any).file_code ?? '');

      const resolvedTitle =
        safeUpdates.title !== undefined
          ? safeUpdates.title
          : (safeUpdates as any).case_title !== undefined
          ? (safeUpdates as any).case_title
          : base.title;

      const resolvedCaseType =
        safeUpdates.case_type !== undefined
          ? safeUpdates.case_type
          : (safeUpdates as any).nature_of_case !== undefined
          ? (safeUpdates as any).nature_of_case
          : (base.case_type || (base as any).nature_of_case);

      const resolvedInstructionsDate =
        (safeUpdates as any).date_of_instructions !== undefined
          ? (safeUpdates as any).date_of_instructions
          : safeUpdates.filingDate !== undefined
          ? safeUpdates.filingDate
          : ((base as any).date_of_instructions ?? base.filingDate);

      const resolvedHearingDate =
        safeUpdates.hearing_date !== undefined
          ? safeUpdates.hearing_date
          : safeUpdates.nextHearingDate !== undefined
          ? safeUpdates.nextHearingDate
          : (base.hearing_date ?? base.nextHearingDate);

      const resolvedClient =
        safeUpdates.client !== undefined
          ? safeUpdates.client
          : safeUpdates.clientName !== undefined
          ? safeUpdates.clientName
          : (safeUpdates as any).client_name !== undefined
          ? (safeUpdates as any).client_name
          : base.clientName;

      const resolvedDistrict =
        (safeUpdates as any).district !== undefined
          ? (safeUpdates as any).district
          : safeUpdates.courtStation !== undefined
          ? safeUpdates.courtStation
          : ((base as any).district ?? base.courtStation);

      const resolvedSummary =
        (safeUpdates as any).subject_matter !== undefined
          ? (safeUpdates as any).subject_matter
          : safeUpdates.briefSummary !== undefined
          ? safeUpdates.briefSummary
          : ((base as any).subject_matter ?? base.briefSummary);

      const resolvedFileLocation =
        safeUpdates.file_location !== undefined
          ? safeUpdates.file_location
          : (safeUpdates as any).physical_file_location !== undefined
          ? (safeUpdates as any).physical_file_location
          : (base.file_location ?? (base as any).physical_file_location);

      const resolvedBranchId = branchObj ? branchObj.id : (safeUpdates.branchId || base.branchId);
      const resolvedBranchName = branchObj
        ? branchObj.name
        : (safeUpdates.branchName || safeUpdates.branch || base.branchName);

      return {
        ...base,
        ...safeUpdates,
        branchId: resolvedBranchId,
        branch_id: resolvedBranchId,
        branchName: resolvedBranchName,
        assigned_branch: resolvedBranchName,
        branch_name: resolvedBranchName,
        branch: resolvedBranchName,
        suitNumber: updatedSuitNo,
        case_number: updatedSuitNo,
        mk_case_no: updatedSuitNo,
        case_no: updatedSuitNo,
        suit_no: updatedRegistrySuitNo,
        file_code: updatedRegistrySuitNo,
        firmRefNumber: updatedFirmRef,
        title: resolvedTitle,
        case_title: resolvedTitle,
        case_type: resolvedCaseType,
        nature_of_case: resolvedCaseType,
        clientName: resolvedClient,
        client_name: resolvedClient,
        client: resolvedClient,
        district: resolvedDistrict,
        courtStation: resolvedDistrict,
        court_station: resolvedDistrict,
        briefSummary: resolvedSummary,
        subject_matter: resolvedSummary,
        brief_summary: resolvedSummary,
        date_of_instructions: resolvedInstructionsDate,
        filingDate: resolvedInstructionsDate,
        filing_date: resolvedInstructionsDate,
        nextHearingDate: resolvedHearingDate,
        hearing_date: resolvedHearingDate,
        next_hearing_date: resolvedHearingDate,
        file_location: resolvedFileLocation,
        physical_file_location: resolvedFileLocation,
        ...(() => {
          const advocatesTouched =
            safeUpdates.persons_in_conduct !== undefined ||
            safeUpdates.person_in_conduct !== undefined ||
            safeUpdates.leadAdvocate !== undefined ||
            safeUpdates.assistingAdvocates !== undefined;
          const resolvedAdvocates = advocatesTouched
            ? extractCaseAdvocateNames(safeUpdates)
            : extractCaseAdvocateNames(base);
          const mergedAdvocateIds =
            safeUpdates.person_in_conduct_ids !== undefined
              ? safeUpdates.person_in_conduct_ids.filter(Boolean)
              : extractCaseAdvocateIds(base);
          const resolvedPrimaryId =
            safeUpdates.person_in_conduct_id !== undefined
              ? safeUpdates.person_in_conduct_id
              : safeUpdates.employee_id !== undefined
              ? safeUpdates.employee_id
              : safeUpdates.lead_advocate_id !== undefined
              ? safeUpdates.lead_advocate_id
              : mergedAdvocateIds[0] ?? base.person_in_conduct_id ?? base.employee_id ?? null;

          return {
            leadAdvocate:
              advocatesTouched && resolvedAdvocates.length === 0
                ? ''
                : (resolvedAdvocates[0] ?? safeUpdates.leadAdvocate ?? base.leadAdvocate ?? ''),
            lead_advocate: resolvedAdvocates.join(', '),
            lead_advocates: resolvedAdvocates.join(', '),
            persons_in_conduct: resolvedAdvocates,
            person_in_conduct:
              advocatesTouched && resolvedAdvocates.length === 0
                ? ''
                : (resolvedAdvocates.join(', ') ||
                  safeUpdates.person_in_conduct ||
                  base.person_in_conduct ||
                  ''),
            assistingAdvocates: resolvedAdvocates.slice(1),
            assisting_advocates: resolvedAdvocates.slice(1),
            person_in_conduct_id: resolvedPrimaryId,
            employee_id: resolvedPrimaryId,
            lead_advocate_id: resolvedPrimaryId,
            person_in_conduct_ids: mergedAdvocateIds,
          };
        })(),
        lastUpdated: nowIso,
      } as CaseItem;
    };

    const optimisticCase: CaseItem | null = baseCase ? buildMergedCase(baseCase) : null;

    if (optimisticCase) {
      setCases((prev) => {
        const hasMatch = prev.some((c) => c.id === caseId);
        const updatedList = hasMatch
          ? prev.map((c) => (c.id === caseId ? buildMergedCase(c) : c))
          : [optimisticCase, ...prev];
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(updatedList));
        } catch (e) {}
        return updatedList;
      });
    }

    setSelectedCase((prev) => (prev && prev.id === caseId ? buildMergedCase(prev) : prev));

    // Build clean partial payload for PocketBase while passing baseCase so existing metadata keys are preserved
    const dbPayload: Partial<CaseItem> = { ...safeUpdates };
    let finalSavedCase: CaseItem | null = optimisticCase;

    try {
      const persisted = await SupabaseService.updateCase(caseId, dbPayload, baseCase);
      if (!persisted) {
        throw new Error('Could not save case updates.');
      }

      const persistedAdvocates = extractCaseAdvocateNames(persisted);
      const persistedAdvocateIds = extractCaseAdvocateIds(persisted);
      const advocatesWereTouched =
        safeUpdates.persons_in_conduct !== undefined ||
        safeUpdates.person_in_conduct !== undefined ||
        safeUpdates.leadAdvocate !== undefined ||
        safeUpdates.assistingAdvocates !== undefined;
      const resolvedPersons =
        advocatesWereTouched && extractCaseAdvocateNames(safeUpdates).length === 0
          ? []
          : persistedAdvocates.length > 0
          ? persistedAdvocates
          : (optimisticCase?.persons_in_conduct || []);

      const resolvedCaseNo =
        persisted.case_number ||
        persisted.suitNumber ||
        (persisted as any).case_no ||
        (safeUpdates.case_number !== undefined
          ? safeUpdates.case_number
          : (optimisticCase?.case_number ?? ''));
      const resolvedSuitNo =
        persisted.suit_no ||
        (persisted as any).file_code ||
        ((safeUpdates as any).suit_no !== undefined
          ? (safeUpdates as any).suit_no
          : (optimisticCase?.suit_no ?? ''));

      const mergedPersisted: CaseItem = {
        ...(optimisticCase || ({} as CaseItem)),
        ...(safeUpdates as any),
        ...persisted,
        id: persisted.id || caseId,
        suitNumber: resolvedCaseNo,
        case_number: resolvedCaseNo,
        mk_case_no: resolvedCaseNo,
        case_no: resolvedCaseNo,
        suit_no: resolvedSuitNo,
        file_code: resolvedSuitNo,
        title: persisted.title || optimisticCase?.title || '',
        district:
          (safeUpdates as any).district !== undefined
            ? (safeUpdates as any).district
            : (persisted.district || persisted.courtStation || optimisticCase?.district || ''),
        courtStation:
          safeUpdates.courtStation !== undefined
            ? safeUpdates.courtStation
            : ((safeUpdates as any).district ?? persisted.courtStation ?? persisted.district ?? optimisticCase?.courtStation ?? ''),
        file_location:
          safeUpdates.file_location !== undefined
            ? safeUpdates.file_location
            : (persisted.file_location || optimisticCase?.file_location || ''),
        physical_file_location:
          safeUpdates.file_location !== undefined
            ? safeUpdates.file_location
            : (persisted.file_location || optimisticCase?.file_location || ''),
        target:
          (safeUpdates as any).target !== undefined
            ? (safeUpdates as any).target
            : (persisted.target ?? optimisticCase?.target ?? ''),
        verdict:
          (safeUpdates as any).verdict !== undefined
            ? (safeUpdates as any).verdict
            : (persisted.verdict ?? optimisticCase?.verdict ?? ''),
        billing_status:
          (safeUpdates as any).billing_status !== undefined
            ? (safeUpdates as any).billing_status
            : (persisted.billing_status ?? optimisticCase?.billing_status ?? ''),
        payment_status:
          (safeUpdates as any).payment_status !== undefined
            ? (safeUpdates as any).payment_status
            : (persisted.payment_status ?? optimisticCase?.payment_status ?? ''),
        year_of_closure:
          (safeUpdates as any).year_of_closure !== undefined
            ? (safeUpdates as any).year_of_closure
            : (persisted.year_of_closure ?? optimisticCase?.year_of_closure ?? null),
        closure_reason: (() => {
          const nextStatus = String(
            safeUpdates.status !== undefined
              ? safeUpdates.status
              : (persisted.status ?? optimisticCase?.status ?? 'Active')
          )
            .trim()
            .toLowerCase();
          if (nextStatus !== 'closed') return '';
          if ((safeUpdates as any).closure_reason !== undefined) {
            return String((safeUpdates as any).closure_reason || '').trim();
          }
          return String(persisted.closure_reason ?? optimisticCase?.closure_reason ?? '').trim();
        })(),
        date_of_instructions:
          (safeUpdates as any).date_of_instructions !== undefined
            ? (safeUpdates as any).date_of_instructions
            : (persisted.date_of_instructions || persisted.filingDate || optimisticCase?.date_of_instructions || ''),
        filingDate:
          safeUpdates.filingDate !== undefined
            ? safeUpdates.filingDate
            : (persisted.filingDate || persisted.date_of_instructions || optimisticCase?.filingDate || ''),
        hearing_date:
          safeUpdates.hearing_date !== undefined
            ? safeUpdates.hearing_date
            : (persisted.hearing_date || persisted.nextHearingDate || optimisticCase?.hearing_date || ''),
        nextHearingDate:
          safeUpdates.nextHearingDate !== undefined
            ? safeUpdates.nextHearingDate
            : (persisted.nextHearingDate || persisted.hearing_date || optimisticCase?.nextHearingDate || ''),
        notes:
          safeUpdates.notes !== undefined
            ? safeUpdates.notes
            : (persisted.notes ?? optimisticCase?.notes ?? ''),
        subject_matter:
          (safeUpdates as any).subject_matter !== undefined
            ? (safeUpdates as any).subject_matter
            : (persisted.subject_matter || persisted.briefSummary || optimisticCase?.subject_matter || ''),
        briefSummary:
          safeUpdates.briefSummary !== undefined
            ? safeUpdates.briefSummary
            : ((safeUpdates as any).subject_matter ?? persisted.briefSummary ?? persisted.subject_matter ?? optimisticCase?.briefSummary ?? ''),
        leadAdvocate:
          advocatesWereTouched && resolvedPersons.length === 0
            ? ''
            : (resolvedPersons[0] || persisted.leadAdvocate || ''),
        persons_in_conduct: resolvedPersons,
        person_in_conduct:
          advocatesWereTouched && resolvedPersons.length === 0
            ? ''
            : (resolvedPersons.join(', ') || persisted.person_in_conduct || ''),
        assistingAdvocates: resolvedPersons.slice(1),
        person_in_conduct_ids:
          advocatesWereTouched && resolvedPersons.length === 0
            ? []
            : persistedAdvocateIds.length > 0
            ? persistedAdvocateIds
            : (optimisticCase?.person_in_conduct_ids || []),
        progressiveNotes:
          persisted.progressiveNotes?.length
            ? persisted.progressiveNotes
            : (safeUpdates as any).progressiveNotes || optimisticCase?.progressiveNotes || [],
        fileMovementHistory:
          persisted.fileMovementHistory?.length
            ? persisted.fileMovementHistory
            : (safeUpdates as any).fileMovementHistory || optimisticCase?.fileMovementHistory || [],
        transferHistory:
          persisted.transferHistory?.length
            ? persisted.transferHistory
            : (safeUpdates as any).transferHistory || optimisticCase?.transferHistory || [],
        lastUpdated: persisted.lastUpdated || nowIso,
      } as CaseItem;
      finalSavedCase = mergedPersisted;

      setCases((prev) => {
        const hasMatch = prev.some((c) => c.id === caseId);
        const nextList = hasMatch
          ? prev.map((c) => (c.id === caseId ? mergedPersisted : c))
          : [mergedPersisted, ...prev];
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(nextList));
        } catch (e) {}
        return nextList;
      });
      setSelectedCase((prev) => (prev && prev.id === caseId ? mergedPersisted : prev));
      broadcastCasesSync();

      if (isSupabaseConfigured && finalSavedCase) {
        SupabaseService.logAudit({
          case_id: finalSavedCase.id,
          case_number: finalSavedCase.suitNumber,
          action: 'UPDATE',
          performed_by: currentUser.id,
          user_email: currentUser.email,
          user_role: currentUser.role,
          branch: finalSavedCase.branchName || currentUser.branchName,
          changes: {
            updatedFields: Object.keys(safeUpdates),
            updates: safeUpdates,
          },
        }).then(() => refreshAuditLogs()).catch(() => {});
      }
    } catch (err: any) {
      if (existing) {
        setCases((prev) => {
          const reverted = prev.map((c) => (c.id === caseId ? existing : c));
          try {
            localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(reverted));
          } catch (e) {}
          return reverted;
        });
        setSelectedCase((prev) => (prev && prev.id === caseId ? existing : prev));
      }
      const errMsg = err?.message || 'Failed to update case record in database.';
      showCleanMessage(`Case update failed: ${errMsg}`, 'error');
      throw new Error(errMsg);
    }

    return finalSavedCase;
  };

  // Permanently delete case from PostgreSQL via DELETE /api/cases/:id
  const deleteCase = async (caseId: string): Promise<boolean> => {
    const effectiveUser = getEffectiveUser(currentUser);
    const existing = cases.find((c) => c.id === caseId);

    if (isManagingPartnerUser(effectiveUser) || !userPermissions.canDeleteCases) {
      showCleanMessage(
        'Permission Denied: Managing Partner cannot delete case records.',
        'warning'
      );
      return false;
    }

    // Enforce strict branch-level isolation: Super Admins and Admins exempt; Finance Assistants & branch staff restricted to own branch
    if (existing && !canUserModifyCase(effectiveUser, existing)) {
      showCleanMessage(
        `View-Only Access: You can only delete cases belonging to your assigned branch (${effectiveUser.branchName || 'your station'}).`,
        'warning'
      );
      return false;
    }

    // 1. Optimistic removal from UI
    setCases((prev) => {
      const nextList = prev.filter((c) => c.id !== caseId);
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(nextList));
      } catch (e) {}
      return nextList;
    });
    if (selectedCase && selectedCase.id === caseId) {
      setSelectedCase(null);
    }

    // 2. Permanently delete via PocketBase service
    try {
      await SupabaseService.deleteCase(caseId);
      broadcastCasesSync();

      if (isSupabaseConfigured) {
        SupabaseService.logAudit({
          case_id: caseId,
          case_number: existing?.suitNumber || caseId,
          action: 'DELETE',
          performed_by: currentUser.id,
          user_email: currentUser.email,
          user_role: currentUser.role,
          branch: existing?.branchName || currentUser.branchName,
          changes: {
            deletedTitle: existing?.title,
            deletedClient: existing?.client,
            deletedAt: new Date().toISOString(),
          },
        }).then(() => refreshAuditLogs()).catch(() => {});
      }
      return true;
    } catch (err) {
      console.error('PostgreSQL deleteCase failed:', err);
      if (existing) {
        setCases((prev) => {
          const restored = [existing, ...prev];
          try {
            localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(restored));
          } catch (e) {}
          return restored;
        });
      }
      return false;
    }
  };

  // Update Case Stage - Permanently persists stage to PostgreSQL
  const updateCaseStage = async (caseId: string, newStage: any): Promise<boolean> => {
    try {
      const res = await updateCase(caseId, { stage: newStage });
      if (res) {
        showCleanMessage(`Case stage updated to "${newStage}".`, 'success');
        return true;
      }
      return false;
    } catch (err: any) {
      console.error('updateCaseStage failed:', err);
      showCleanMessage(err?.message || 'Failed to update case stage.', 'error');
      return false;
    }
  };

  const fetchFreshDataFromSupabase = async (options?: {
    forceRefresh?: boolean;
    userOverride?: User;
    branchIdOverride?: string;
  }) => {
    const latestCtx = latestCasesContextRef.current;
    const activeUser = options?.userOverride || latestCtx.currentUser;
    const activeBranches = latestCtx.branches;
    const activeUsers = latestCtx.availableUsers;
    const rawBranchFilter =
      options?.branchIdOverride !== undefined ? options.branchIdOverride : latestCtx.selectedBranchFilter;
    const normalizedFilterStr = String(rawBranchFilter || '').trim().toLowerCase();
    const cleanBranchFilter =
      !normalizedFilterStr ||
      normalizedFilterStr === 'all' ||
      normalizedFilterStr === 'all branches' ||
      normalizedFilterStr === 'all firm branches' ||
      normalizedFilterStr === '(all firm branches)'
        ? 'all'
        : String(rawBranchFilter || '').trim();

    const scopeBranchId = canUserViewAllBranches(activeUser)
      ? cleanBranchFilter
      : activeUser.branchId || 'kla-hq';
    const normalizedScope = scopeBranchId || 'all';
    const scopeChanged = lastCasesScopeRef.current !== normalizedScope;

    if (
      !options?.forceRefresh &&
      !scopeChanged &&
      Date.now() - lastCasesFetchAtRef.current < 5000
    ) {
      return;
    }

    if (casesFetchInFlightRef.current) {
      if (options?.forceRefresh || scopeChanged) {
        pendingForceCasesRefreshRef.current = true;
        pendingCasesRefreshOptsRef.current = {
          userOverride: options?.userOverride,
          branchIdOverride: options?.branchIdOverride,
        };
        try {
          await casesFetchInFlightRef.current;
        } catch {}
        if (!casesFetchInFlightRef.current && pendingForceCasesRefreshRef.current) {
          const queuedOpts = pendingCasesRefreshOptsRef.current || undefined;
          pendingForceCasesRefreshRef.current = false;
          pendingCasesRefreshOptsRef.current = null;
          return fetchFreshDataFromSupabase({ forceRefresh: true, ...(queuedOpts || {}) });
        }
        return;
      }
      return casesFetchInFlightRef.current;
    }

    const scopeBranchObj =
      normalizedScope !== 'all'
        ? activeBranches.find((b) => b.id === normalizedScope)
        : undefined;

    const run = (async () => {
      try {
        lastCasesScopeRef.current = normalizedScope;
        const staffNameCandidates = !canUserViewAllBranches(activeUser)
          ? Array.from(
              new Set(
                [
                  activeUser?.name,
                  (activeUser as any)?.fullName,
                  (activeUser as any)?.full_name,
                  ...activeUsers
                    .filter(
                      (u) =>
                        (activeUser?.id && u.id === activeUser.id) ||
                        (activeUser?.email && u.email?.toLowerCase() === activeUser.email.toLowerCase())
                    )
                    .map((u) => u.name),
                ]
                  .map((v) => String(v || '').trim())
                  .filter(Boolean)
              )
            )
          : undefined;

        const liveCases = await SupabaseService.fetchCases({
          branchId: normalizedScope,
          branchName: scopeBranchObj?.name || activeUser.branchName,
          staffNames: staffNameCandidates,
          forceRefresh: options?.forceRefresh || scopeChanged,
        });

        if (liveCases) {
          const hasValidPbAuth = Boolean(pb.authStore.isValid && pb.authStore.token);
          if (liveCases.length > 0) {
            lastCasesFetchAtRef.current = Date.now();
          }
          let syncedRemoteById = new Map<string, CaseItem>();
          setCases((prev) => {
            if (liveCases.length === 0 && !hasValidPbAuth && prev.length > 0) {
              return prev;
            }
            const prevById = new Map(prev.map((p) => [p.id, p]));
            const remoteIds = new Set(liveCases.map((lc) => String(lc.id)));
            const unsyncedLocal = prev.filter(
              (c) => c?.id && String(c.id).startsWith('case-') && !remoteIds.has(String(c.id))
            );
            const mergedRemote = liveCases.map((lc) => {
              const old = prevById.get(lc.id);
              if (!old) return lc;
              return {
                ...lc,
                progressiveNotes: lc.progressiveNotes?.length ? lc.progressiveNotes : (old.progressiveNotes || []),
                fileMovementHistory: lc.fileMovementHistory?.length ? lc.fileMovementHistory : (old.fileMovementHistory || []),
                transferHistory: lc.transferHistory?.length ? lc.transferHistory : (old.transferHistory || []),
                suit_no: lc.suit_no !== undefined ? lc.suit_no : (old.suit_no || ''),
                target: lc.target !== undefined ? lc.target : (old.target || ''),
                verdict: lc.verdict !== undefined ? lc.verdict : (old.verdict || ''),
              };
            });
            syncedRemoteById = new Map(mergedRemote.map((m) => [m.id, m]));
            const preservedOtherBranches =
              normalizedScope !== 'all'
                ? prev.filter((c) => {
                    if (!c?.id || String(c.id).startsWith('case-') || remoteIds.has(String(c.id))) return false;
                    return resolveBranchId(c.branchId, c.branchName || c.branch) !== normalizedScope;
                  })
                : [];
            const merged = [...unsyncedLocal, ...mergedRemote, ...preservedOtherBranches];
            try {
              localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(merged));
            } catch (e) {}
            return merged;
          });
          setSelectedCase((prev) => {
            if (!prev?.id) return prev;
            const fresh = syncedRemoteById.get(prev.id);
            if (!fresh) return prev;
            const prevMs = prev.lastUpdated ? Date.parse(prev.lastUpdated) : 0;
            const freshMs = fresh.lastUpdated ? Date.parse(fresh.lastUpdated) : 0;
            return freshMs >= prevMs ? fresh : prev;
          });
          setIsServerConnected(true);
          setLastGlobalSync(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        }

        if (options?.forceRefresh) {
          SupabaseService.fetchDocuments({ forceRefresh: true })
            .then((pbDocuments) => {
              if (!Array.isArray(pbDocuments)) return;
              setDocuments((prev) => {
                const remoteIds = new Set(pbDocuments.map((d) => String(d.id)));
                const unsyncedLocal = prev.filter(
                  (d) =>
                    d &&
                    !isDemoDocumentRecord(d) &&
                    String(d.id || '').startsWith('doc-') &&
                    !remoteIds.has(String(d.id))
                );
                const merged = [...unsyncedLocal, ...pbDocuments.filter((d) => !isDemoDocumentRecord(d))];
                try {
                  localStorage.setItem(LOCAL_STORAGE_KEY_DOCS, JSON.stringify(merged));
                } catch (e) {}
                return merged;
              });
            })
            .catch(() => {});
        }
      } catch (err) {
        console.warn('fetchFreshDataFromSupabase (PocketBase) error:', err);
      } finally {
        casesFetchInFlightRef.current = null;
        if (pendingForceCasesRefreshRef.current) {
          const queuedOpts = pendingCasesRefreshOptsRef.current || undefined;
          pendingForceCasesRefreshRef.current = false;
          pendingCasesRefreshOptsRef.current = null;
          void fetchFreshDataFromSupabase({ forceRefresh: true, ...(queuedOpts || {}) });
        }
      }
    })();

    casesFetchInFlightRef.current = run;
    return run;
  };

  const refreshCasesFromSupabase = fetchFreshDataFromSupabase;

  // Transfer Case to Branch - Permanently writes branch transfer & history to Supabase + localStorage
  const transferCaseToBranch = async (caseId: string, targetBranchId: string, reason: string): Promise<boolean> => {
    const effectiveUser = getEffectiveUser(currentUser);
    if (
      !isUserAdmin(effectiveUser) ||
      isKampalaCaseEditAdminUser(effectiveUser) ||
      !userPermissions.canEditCases
    ) {
      showCleanMessage(
        'Permission Denied: Only Super Administrators can transfer case files between branches.',
        'warning'
      );
      return false;
    }
    const targetBranch = branches.find((b) => b.id === targetBranchId);
    if (!targetBranch) return false;

    const existing = cases.find((c) => c.id === caseId) || (selectedCase?.id === caseId ? selectedCase : undefined);
    const oldBranch = existing?.branchName || 'Previous Station';
    const transferEntry = {
      fromBranch: oldBranch,
      toBranch: targetBranch.name,
      transferDate: new Date().toISOString().split('T')[0],
      reason,
      approvedBy: currentUser.name,
    };
    const nextHistory = [...(existing?.transferHistory || []), transferEntry];
    const nextCourtStation = `${targetBranch.city} High Court Circuit`;
    const nowIso = new Date().toISOString();

    setCases((prev) => {
      const updatedList = prev.map((c) =>
        c.id === caseId
          ? {
              ...c,
              branchId: targetBranch.id,
              branchName: targetBranch.name,
              branch: targetBranch.name,
              courtStation: nextCourtStation,
              lastUpdated: nowIso,
              transferHistory: nextHistory,
            }
          : c
      );
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(updatedList));
      } catch (e) {}
      return updatedList;
    });

    if (selectedCase && selectedCase.id === caseId) {
      setSelectedCase((prev) =>
        prev
          ? {
              ...prev,
              branchId: targetBranch.id,
              branchName: targetBranch.name,
              branch: targetBranch.name,
              courtStation: nextCourtStation,
              lastUpdated: nowIso,
              transferHistory: nextHistory,
            }
          : null
      );
    }

    try {
      await updateCase(caseId, {
        branchId: targetBranch.id,
        branchName: targetBranch.name,
        branch: targetBranch.name,
        courtStation: nextCourtStation,
        transferHistory: nextHistory,
      } as any);
      showCleanMessage(`Matter transferred to ${targetBranch.name}.`, 'success');
    } catch (err: any) {
      console.error('transferCaseToBranch persistence error:', err);
      showCleanMessage(err?.message || 'Failed to persist branch transfer to database.', 'error');
      return false;
    }

    // Log the transfer in sync logs
    const log: SyncLog = {
      id: `sync-xfer-${Date.now()}`,
      timestamp: nowIso,
      branchId: targetBranch.id,
      branchName: targetBranch.name,
      action: `Cross-Branch Case Transfer Approved`,
      recordsSynced: 1,
      status: 'SUCCESS',
      latencyMs: 24,
      details: `Matter transferred to ${targetBranch.name} branch. Reason: ${reason} (Approved by ${currentUser.name})`,
    };
    setSyncLogs((prev) => [log, ...prev]);
    return true;
  };

  // Add Court Hearing
  const addHearing = (hearingData: Omit<CourtHearing, 'id'>) => {
    const newHearing: CourtHearing = {
      ...hearingData,
      id: `hear-${Date.now()}`,
    };
    setHearings((prev) => [newHearing, ...prev]);

    // Update the hearing_date and nextHearingDate on the corresponding case
    setCases((prev) => {
      const updated = prev.map((c) => {
        if (c.id === hearingData.caseId) {
          return {
            ...c,
            hearing_date: hearingData.hearingDate,
            nextHearingDate: hearingData.hearingDate,
            nextHearingPurpose: hearingData.hearingPurpose,
            nextHearingJudge: hearingData.presidingJudge,
            lastUpdated: new Date().toISOString(),
          };
        }
        return c;
      });
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(updated));
      } catch (e) {}
      return updated;
    });

    if (selectedCase && selectedCase.id === hearingData.caseId) {
      setSelectedCase((prev) =>
        prev
          ? {
              ...prev,
              hearing_date: hearingData.hearingDate,
              nextHearingDate: hearingData.hearingDate,
              nextHearingPurpose: hearingData.hearingPurpose,
              nextHearingJudge: hearingData.presidingJudge,
              lastUpdated: new Date().toISOString(),
            }
          : null
      );
    }

    // Persist hearing to Supabase if available, and sync case hearing date via /api/cases/:id
    if (isSupabaseConfigured) {
      SupabaseService.upsertHearing(newHearing).catch((err) => {
        console.warn('Supabase upsertHearing non-fatal error:', err);
      });
    }
    if (hearingData.caseId) {
      SupabaseService.updateCase(hearingData.caseId, {
        hearing_date: hearingData.hearingDate,
        nextHearingDate: hearingData.hearingDate,
        nextHearingPurpose: hearingData.hearingPurpose,
        nextHearingJudge: hearingData.presidingJudge,
      }).catch((err) => console.warn('PostgreSQL case sync hearing_date non-fatal error:', err));
    }
    showCleanMessage('Court hearing scheduled and synchronized.', 'success');
  };

  // Update Hearing Outcome
  const updateHearingOutcome = (
    hearingId: string,
    outcome: {
      status: 'Completed' | 'Adjourned' | 'Part-Heard';
      courtNotes: string;
      nextHearingDate?: string;
      nextDirections?: string;
    }
  ) => {
    setHearings((prev) =>
      prev.map((h) => {
        if (h.id === hearingId) {
          const updatedHearing: CourtHearing = {
            ...h,
            status: outcome.status,
            courtNotes: outcome.courtNotes,
            nextHearingDate: outcome.nextHearingDate,
            nextDirections: outcome.nextDirections,
          };
          if (isSupabaseConfigured) {
            SupabaseService.upsertHearing(updatedHearing).catch((err) =>
              console.warn('Supabase update hearing outcome error:', err)
            );
          }
          return updatedHearing;
        }
        return h;
      })
    );

    // If an adjournment next hearing date was given, also update the case
    const currentHearing = hearings.find((h) => h.id === hearingId);
    if (currentHearing && outcome.nextHearingDate) {
      setCases((prev) => {
        const updated = prev.map((c) => {
          if (c.id === currentHearing.caseId) {
            return {
              ...c,
              hearing_date: outcome.nextHearingDate,
              nextHearingDate: outcome.nextHearingDate,
              nextHearingPurpose: outcome.nextDirections || 'Further Hearing',
              lastUpdated: new Date().toISOString(),
            };
          }
          return c;
        });
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(updated));
        } catch (e) {}
        return updated;
      });

      if (currentHearing.caseId) {
        SupabaseService.updateCase(currentHearing.caseId, {
          hearing_date: outcome.nextHearingDate,
          nextHearingDate: outcome.nextHearingDate,
          nextHearingPurpose: outcome.nextDirections || 'Further Hearing',
        }).catch((err) => console.warn('PostgreSQL case sync outcome error:', err));
      }
    }
    showCleanMessage('Hearing outcome updated.', 'success');
  };

  // Add Document (optimistic local state + cache + PocketBase persistence when available)
  const addDocument = (docData: Omit<PleadingDocument, 'id'>) => {
    const matchedCase = cases.find((c) => c.id === docData.caseId);
    const resolvedBranchId =
      docData.branchId ||
      matchedCase?.branchId ||
      (selectedBranchFilter && selectedBranchFilter !== 'all' ? selectedBranchFilter : currentUser?.branchId);
    const resolvedBranchName =
      docData.branchName ||
      matchedCase?.branchName ||
      matchedCase?.branch ||
      branches.find((b) => b.id === resolvedBranchId)?.name ||
      currentUser?.branchName;

    const normalizedPayload: Omit<PleadingDocument, 'id'> = {
      ...docData,
      title: String(docData.title || '').trim(),
      suitNumber: String(docData.suitNumber || matchedCase?.suitNumber || matchedCase?.firmRefNumber || '').trim(),
      fileSize: docData.fileSize?.trim() || undefined,
      summary: docData.summary?.trim() || undefined,
      courtRegistryStamp: Boolean(docData.courtRegistryStamp),
      branchId: resolvedBranchId || undefined,
      branchName: resolvedBranchName || undefined,
    };

    const tempId = `doc-${Date.now()}`;
    const newDoc: PleadingDocument = {
      ...normalizedPayload,
      id: tempId,
    };

    setDocuments((prev) => {
      const updated = [newDoc, ...prev];
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_DOCS, JSON.stringify(updated));
      } catch (e) {}
      return updated;
    });

    // Increment document count on the matched case
    if (normalizedPayload.caseId) {
      setCases((prev) => {
        let changed = false;
        const updated = prev.map((c) => {
          if (c.id === normalizedPayload.caseId) {
            changed = true;
            return {
              ...c,
              documentsCount: (c.documentsCount || 0) + 1,
              lastUpdated: new Date().toISOString(),
            };
          }
          return c;
        });
        if (changed) {
          try {
            localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(updated));
          } catch (e) {}
        }
        return changed ? updated : prev;
      });
    }

    SupabaseService.createDocument(normalizedPayload)
      .then((persisted) => {
        if (!persisted?.id) return;
        setDocuments((prev) => {
          const updated = prev.map((d) => (d.id === tempId ? { ...newDoc, ...persisted } : d));
          try {
            localStorage.setItem(LOCAL_STORAGE_KEY_DOCS, JSON.stringify(updated));
          } catch (e) {}
          return updated;
        });
      })
      .catch((err) => {
        console.warn('[PocketBase] Document persistence fallback notice:', err);
      });

    showCleanMessage(`Document "${normalizedPayload.title}" indexed to case file.`, 'success');
  };

  // Enterprise Conflict Check Engine
  const runConflictCheck = (query: string): ConflictCheckResult => {
    const q = query.toLowerCase().trim();
    if (!q) {
      return {
        searchQuery: query,
        timestamp: new Date().toISOString(),
        checkedBy: currentUser.name,
        hasConflict: false,
        matchedCases: [],
      };
    }

    const matchedCases: ConflictCheckResult['matchedCases'] = [];

    cases.forEach((c) => {
      // Check each party
      c.parties.forEach((p) => {
        if (p.name.toLowerCase().includes(q)) {
          matchedCases.push({
            caseId: c.id,
            suitNumber: c.suitNumber,
            caseTitle: c.title,
            partyName: p.name,
            partyType: p.type,
            representedByFirm: p.representedByFirm,
            branchName: c.branchName,
            leadAdvocate: c.leadAdvocate,
          });
        }
      });

      // Also check opposing counsel/firm if query matches
      if (c.opposingFirm.toLowerCase().includes(q) || c.opposingCounsel.toLowerCase().includes(q)) {
        matchedCases.push({
          caseId: c.id,
          suitNumber: c.suitNumber,
          caseTitle: c.title,
          partyName: `Opposing: ${c.opposingFirm} (${c.opposingCounsel})`,
          partyType: 'Adversary Counsel',
          representedByFirm: false,
          branchName: c.branchName,
          leadAdvocate: c.leadAdvocate,
        });
      }
    });

    return {
      searchQuery: query,
      timestamp: new Date().toISOString(),
      checkedBy: currentUser.name,
      hasConflict: matchedCases.length > 0,
      matchedCases,
    };
  };

  // Export Catalogue to CSV - Restricted strictly to Super Admin
  const exportCatalogueToCsv = () => {
    if (!userPermissions.canBulkExport) {
      console.warn('Access denied: Bulk export is restricted to Super Admin.');
      return;
    }
    const headers = [
      'MK File No.',
      'Court Suit No.',
      'Firm Ref',
      'Case Title',
      'Court Division',
      'Court Station',
      'Stage',
      'Priority',
      'Branch',
      'Lead Advocate',
      'Claim Value UGX',
      'Filing Date',
      'Next Hearing Date',
      'Next Hearing Purpose',
      'Opposing Firm',
    ];

    const rows = filteredCases.map((c) => [
      `"${c.case_number || c.suitNumber || ''}"`,
      `"${c.suit_no || ''}"`,
      `"${c.firmRefNumber}"`,
      `"${c.title.replace(/"/g, '""')}"`,
      `"${c.division}"`,
      `"${c.courtStation}"`,
      `"${c.stage}"`,
      `"${c.priority}"`,
      `"${c.branchName}"`,
      `"${c.leadAdvocate}"`,
      c.claimValueUGX,
      `"${c.filingDate}"`,
      `"${c.nextHearingDate || 'N/A'}"`,
      `"${(c.nextHearingPurpose || 'N/A').replace(/"/g, '""')}"`,
      `"${c.opposingFirm.replace(/"/g, '""')}"`,
    ]);

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map((e) => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `MK_Case_Catalogue_Export_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Import cases from Excel (.xlsx, .xls, .csv) - Safely appends and permanently writes to Supabase
  const importCasesFromExcel = async (
    importedData: any[],
    onProgress?: (processed: number, total: number) => void
  ): Promise<{ success: boolean; count: number; error?: string }> => {
    if (!userPermissions.canBulkImport) {
      console.warn('Access denied: Excel bulk import is restricted to Super Admin only.');
      return { success: false, count: 0, error: 'Access denied: Super Admin permission required for bulk import.' };
    }

    if (!importedData || importedData.length === 0) {
      return { success: true, count: 0 };
    }

    const currentBranchFilterObj = selectedBranchFilter !== 'all' ? branches.find((b) => b.id === selectedBranchFilter) : null;
    const defaultBranch = currentBranchFilterObj || branches.find((b) => b.id === 'kla-hq') || branches[0];

    const formattedCases: CaseItem[] = importedData.map((raw, idx) => {
      const rawBranchStr = String(raw.branch || raw.branchName || '').trim();
      let foundBranch = defaultBranch;

      if (rawBranchStr) {
        const matched = branches.find(
          (b) =>
            b.name.toLowerCase().includes(rawBranchStr.toLowerCase()) ||
            b.city.toLowerCase().includes(rawBranchStr.toLowerCase()) ||
            b.id.toLowerCase() === rawBranchStr.toLowerCase()
        );
        if (matched) foundBranch = matched;
      }

      // Parse all persons in conduct (lead + all co-counsel/assisting advocates)
      let persons = extractCaseAdvocateNames(raw);
      if (persons.length === 0) persons = [currentUser.name || 'Advocate In Conduct'];

      const leadAdvocate = persons[0];
      const assistingAdvocates = persons.slice(1);
      // Strictly maintain exact user File NO. as per uploaded Excel, or "" if original had no number
      const fileNumber = cleanCaseNumber(
        raw.file_no ||
        raw.file_number ||
        raw['File NO.'] ||
        raw['File No.'] ||
        raw['File No'] ||
        raw['FILE NO.'] ||
        raw['FILE NO'] ||
        raw['File Number'] ||
        raw.case_number ||
        raw.suitNumber ||
        ''
      );
      const clientName = raw.client || raw.clientName || 'Client';

      const statusStr = String(raw.status || '').toLowerCase();
      const normalizedStatus = statusStr.includes('inact')
        ? 'Inactive'
        : statusStr.includes('instruct')
        ? 'Instructions'
        : statusStr.includes('pend')
        ? 'Pending'
        : statusStr.includes('dorm')
        ? 'Dormant'
        : statusStr.includes('clos') || statusStr.includes('arch')
        ? 'Archived'
        : 'Active';

      const hearingDate = raw.hearing_date || raw.nextHearingDate || undefined;

      return {
        id: `case-imp-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 6)}`,
        suitNumber: fileNumber,
        firmRefNumber: cleanCaseNumber(raw.firmRefNumber || ''),
        title: raw.title || (clientName ? `Matter of ${clientName}` : 'Litigation Matter'),
        court: raw.court || 'High Court of Uganda',
        division: String(raw.case_type || '').includes('Commercial')
          ? 'High Court (Commercial Division)'
          : String(raw.case_type || '').includes('Land')
          ? 'High Court (Land Division)'
          : 'High Court (Civil Division)',
        presidingJudge: raw.presidingJudge || raw.judge || raw.court || '',
        courtStation: raw.district || foundBranch.city || 'Kampala',
        stage: 'Pleadings & Defense',
        priority: 'Standard',
        branchId: foundBranch.id,
        branchName: foundBranch.name,
        leadAdvocate,
        assistingAdvocates,
        parties: [
          { name: clientName, type: 'Plaintiff / Claimant', representedByFirm: true },
          { name: raw.opposingParty || 'Opposing Party', type: 'Defendant / Respondent', representedByFirm: false },
        ],
        opposingFirm: raw.opposingFirm || '',
        opposingCounsel: raw.opposingCounsel || '',
        claimValueUGX: Number(raw.claimValueUGX) || 0,
        filingDate: raw.date_of_instructions || new Date().toISOString().split('T')[0],
        nextHearingDate: hearingDate,
        syncedAcrossBranches: true,
        briefSummary: raw.subject_matter || 'Imported case record.',
        reliefsSought: ['Judgment and remedies as prayed.'],
        documentsCount: 0,
        lastUpdated: new Date().toISOString(),
        status: normalizedStatus as any,

        // Specific fields
        case_number: fileNumber,
        case_type: raw.case_type || 'Civil',
        client: clientName,
        clientName: clientName,
        branch: foundBranch.name,
        date_of_instructions: raw.date_of_instructions || '',
        district: raw.district || foundBranch.city || 'Kampala',
        subject_matter: raw.subject_matter || '',
        notes: raw.notes || '',
        hearing_date: hearingDate || '',
        target: raw.target || '',
        file_location: raw.file_location || `${foundBranch.city.toUpperCase()} OFFICE`,
        year_of_closure: raw.year_of_closure || null,
        closure_reason:
          String(normalizedStatus).trim().toLowerCase() === 'closed'
            ? String(raw.closure_reason || '').trim()
            : '',
        billing_status: raw.billing_status || '',
        payment_status: raw.payment_status || '',
        verdict: raw.verdict || '',
        person_in_conduct: persons.join(', '),
        persons_in_conduct: persons,
        fileMovementHistory: raw.fileMovementHistory?.length
          ? raw.fileMovementHistory
          : [
              {
                id: `fmov-imp-${Date.now()}-${idx}`,
                timestamp: new Date().toISOString(),
                fromLocation: 'Intake / Registry Intake Desk',
                toLocation: raw.file_location || `${foundBranch.city.toUpperCase()} OFFICE - Cabinet`,
                movedBy: currentUser.name || 'Registry Clerk',
                reason: 'Initial file catalogued & assigned to branch archive',
                status: 'At Registry',
              },
            ],
        progressiveNotes: raw.progressiveNotes?.length
          ? raw.progressiveNotes
          : (raw.notes?.trim()
          ? [
              {
                id: `pnote-imp-${Date.now()}-${idx}`,
                timestamp: new Date().toISOString(),
                author: persons[0] || currentUser.name,
                authorRole: 'Counsel In Conduct',
                category: 'General',
                content: raw.notes.trim(),
              },
            ]
          : []),
      };
    });

    // Permanently insert into PostgreSQL cases table via /api/cases/batch (Safe append, preserving existing cases)
    let insertedCount = 0;
    try {
      const batchCases = formattedCases.map((fc) => ({
        ...fc,
        id: fc.id && !String(fc.id).startsWith('case-') ? fc.id : generateUuid(),
      }));
      const result = await SupabaseService.bulkInsertCases(batchCases, 50, onProgress);
      insertedCount = result.insertedCount;

      if (!result.success && insertedCount === 0 && result.errors.length > 0) {
        const firstErr = result.errors[0];
        const errorMsg = firstErr?.message || 'Failed to insert cases into PostgreSQL.';
        return { success: false, count: 0, error: errorMsg };
      }
    } catch (err: any) {
      console.error('Error during bulkInsertCases to PostgreSQL:', err);
      return { success: false, count: 0, error: err?.message || 'PostgreSQL batch insertion failed.' };
    }

    // Immediately refresh from PostgreSQL /api/cases and notify sibling tabs
    await refreshCasesFromSupabase();
    broadcastCasesSync();

    // Log the sync event
    const syncLog: SyncLog = {
      id: `sync-import-${Date.now()}`,
      timestamp: new Date().toISOString(),
      branchId: defaultBranch.id,
      branchName: defaultBranch.name,
      action: `Excel Import Completed: ${insertedCount} Cases`,
      recordsSynced: insertedCount,
      status: 'SUCCESS',
      latencyMs: 38,
      details: `Permanently wrote ${insertedCount} imported case records to PostgreSQL cases table via /api/cases/batch.`,
    };
    setSyncLogs((prev) => [syncLog, ...prev]);

    return { success: true, count: insertedCount };
  };

  // Add physical file movement record (persists to localStorage, Supabase, and workstation backend)
  const addFileMovement = async (
    caseId: string,
    movement: Omit<FileMovementRecord, 'id' | 'timestamp'>
  ): Promise<boolean> => {
    const effectiveUser = getEffectiveUser(currentUser);
    const target = cases.find((c) => c.id === caseId) || (selectedCase?.id === caseId ? selectedCase : undefined);
    if (isManagingPartnerUser(effectiveUser) || (target && !canUserModifyCase(effectiveUser, target))) {
      showCleanMessage(
        isManagingPartnerUser(effectiveUser)
          ? 'Read-Only Case Access: Managing Partner can add case notes but cannot edit file custody records.'
          : `View-Only Access: You can only log file movements for cases in your assigned branch (${effectiveUser.branchName || 'your station'}).`,
        'warning'
      );
      return false;
    }

    const newRecord: FileMovementRecord = {
      ...movement,
      id: `fmov-${Date.now()}`,
      timestamp: new Date().toISOString(),
    };
    const nextLocation = movement.toLocation || target?.file_location || 'Central Registry Safe';
    const nextHistory = [newRecord, ...(target?.fileMovementHistory || [])];
    const nowIso = new Date().toISOString();

    setCases((prev) => {
      const updatedList = prev.map((c) =>
        c.id === caseId
          ? {
              ...c,
              file_location: nextLocation,
              fileMovementHistory: nextHistory,
              lastUpdated: nowIso,
            }
          : c
      );
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(updatedList));
      } catch (e) {}
      return updatedList;
    });

    setSelectedCase((prev) => {
      if (!prev || prev.id !== caseId) return prev;
      return {
        ...prev,
        file_location: nextLocation,
        fileMovementHistory: nextHistory,
        lastUpdated: nowIso,
      };
    });

    try {
      await updateCase(caseId, {
        file_location: nextLocation,
        fileMovementHistory: nextHistory,
      } as any);
      showCleanMessage(`File movement logged (${nextLocation}).`, 'success');
      return true;
    } catch (err: any) {
      console.error('addFileMovement persistence error:', err);
      showCleanMessage(err?.message || 'Could not save file movement to database.', 'error');
      return false;
    }
  };

  // Add continuous progressive note (persists to localStorage, Supabase, and workstation backend)
  const addProgressiveNote = async (
    caseId: string,
    note: Omit<ProgressiveNote, 'id' | 'timestamp'>
  ): Promise<boolean> => {
    const effectiveUser = getEffectiveUser(currentUser);
    const target = cases.find((c) => c.id === caseId) || (selectedCase?.id === caseId ? selectedCase : undefined);
    if (target && !canUserAddCaseNote(effectiveUser, target)) {
      showCleanMessage(
        `View-Only Access: You can only add notes for cases belonging to your assigned branch (${effectiveUser.branchName || 'your station'}).`,
        'warning'
      );
      return false;
    }

    const newNote: ProgressiveNote = {
      ...note,
      id: `pnote-${Date.now()}`,
      timestamp: new Date().toISOString(),
    };

    const nextNotes = [newNote, ...(target?.progressiveNotes || [])];
    const nowIso = new Date().toISOString();

    setCases((prev) => {
      const updatedList = prev.map((c) =>
        c.id === caseId
          ? {
              ...c,
              progressiveNotes: nextNotes,
              lastUpdated: nowIso,
            }
          : c
      );
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY_CASES, JSON.stringify(updatedList));
      } catch (e) {}
      return updatedList;
    });

    setSelectedCase((prev) => {
      if (!prev || prev.id !== caseId) return prev;
      return {
        ...prev,
        progressiveNotes: nextNotes,
        lastUpdated: nowIso,
      };
    });

    try {
      await updateCase(caseId, {
        progressiveNotes: nextNotes,
      } as any);
      showCleanMessage('Progressive trail note saved.', 'success');
      return true;
    } catch (err: any) {
      console.error('addProgressiveNote persistence error:', err);
      showCleanMessage(err?.message || 'Could not save progressive note to database.', 'error');
      return false;
    }
  };

  const handleSetPrintableCauseDate = (date: string | null) => {
    if (date !== null && !userPermissions.canPrintCauseList) {
      console.warn('Unauthorized: Daily cause list printing is restricted to Branch Administrators and Super Admin.');
      return;
    }
    setPrintableCauseDate(date);
  };

  return (
    <AppContext.Provider
      value={{
        currentUser,
        setCurrentUser,
        availableUsers,
        isAuthenticated,
        login,
        handleLoginSuccess,
        logout,
        roles,
        userPermissions,
        addCustomRole,
        updateCustomRole,
        deleteCustomRole,
        assignUserRole,
        addUser,
        updateUser,
        handleSaveStaff,
        updateUserPassword,
        toggleSuspendUser,
        deleteUser,
        branches,
        selectedBranchFilter,
        setSelectedBranchFilter,
        systemSettings,
        updateSystemSettings,
        resetSystemSettingsToDefault,
        selectedLawyerFilter,
        setSelectedLawyerFilter,
        selectedCaseStaffFilter,
        setSelectedCaseStaffFilter,
        addBranch,
        updateBranch,
        deleteBranch,
        activeTab,
        setActiveTab,
        navigateToRoute,
        mortgageAction,
        mortgageActionNonce,
        triggerMortgageAction,
        selectedMortgageBank,
        setSelectedMortgageBank,
        openMortgageBank,
        selectedStaffKey,
        setSelectedStaffKey,
        staffDiaryEntries,
        addStaffDiaryEntry,
        updateStaffDiaryEntry,
        deleteStaffDiaryEntry,
        toggleStaffDiaryComplete,
        searchQuery,
        setSearchQuery,
        cases,
        filteredCases,
        selectedCase,
        setSelectedCase,
        hearings,
        documents,
        syncLogs,
        isSyncing,
        lastGlobalSync,
        isMobileMenuOpen,
        setIsMobileMenuOpen,
        isNewCaseModalOpen,
        setIsNewCaseModalOpen,
        isImportModalOpen,
        setIsImportModalOpen,
        isAuthModalOpen,
        setIsAuthModalOpen,
        authMode,
        setAuthMode,
        triggerManualSync,
        addCase,
        updateCase,
        deleteCase,
        refreshCasesFromSupabase,
        fetchFreshDataFromSupabase,
        syncPendingCasesToCloud,
        refreshStaffFromSupabase,
        fetchUsers: refreshStaffFromSupabase,
        fetchUserProfile,
        updateCaseStage,
        transferCaseToBranch,
        addHearing,
        updateHearingOutcome,
        addDocument,
        runConflictCheck,
        exportCatalogueToCsv,
        importCasesFromExcel,
        addFileMovement,
        addProgressiveNote,
        printableCauseDate,
        setPrintableCauseDate: handleSetPrintableCauseDate,
        isServerConnected,
        isCpanelMigrationModalOpen,
        setIsCpanelMigrationModalOpen,
        auditLogs,
        refreshAuditLogs,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
