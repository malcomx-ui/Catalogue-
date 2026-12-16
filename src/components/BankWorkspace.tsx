import React, { useState, useEffect, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import {
  FileSpreadsheet,
  AlertTriangle,
  X,
  Eye,
  Edit3,
  LayoutGrid,
  Table2,
  ChevronLeft,
  ChevronRight,
  Printer,
  Lock,
  Trash2,
} from 'lucide-react';
import { safePbGetFullList } from '../lib/pocketbase';
import { MortgageService, MONTHS } from '../services/mortgageService';
import { AddMortgageModal } from './AddMortgageModal';
import { EditMortgageModal } from './EditMortgageModal';
import { ImportMortgagesModal } from './ImportMortgagesModal';
import { MortgageFilterBar, MortgageFilters } from './MortgageFilterBar';
import {
  getEffectiveUser,
  isUserAdmin,
  isStrictSuperAdmin,
  isAdminFinanceAssistant,
  canUserModifyMortgage,
  canUserImportMortgages,
  isBranchScopedMortgageViewer,
  resolveBranchMeta,
  resolveBranchId,
  isFirmBranchName,
} from '../lib/supabase';
import { canViewTotalPortfolioValue } from '../utils/permissions';
import { useApp } from '../context/AppContext';
import { showCleanMessage } from '../utils/notification';
import { StatusBadge } from './common/StatusBadge';
import { RowActionMenu } from './common/RowActionMenu';
import {
  isCentenaryBank,
  hasIndependentModule,
  isIMBank,
  isBarodaBank,
  isKCBBank,
} from './mortgages/banks/bankConfigs';
import { hasEffectiveMortgageBankAccess } from '../services/mortgageAccessService';
import { IMBankReportModule } from './mortgages/banks/IMBankReportModule';
import { BarodaReportModule } from './mortgages/banks/BarodaReportModule';
import { KCBReportModule } from './mortgages/banks/KCBReportModule';
import MortgageRegisterTable from './mortgages/MortgageRegisterTable';

export interface BankWorkspaceProps {
  bankName: string;
  currentUser?: any;
  onBack: () => void;
  externalAction?: 'workspace' | 'add' | 'import';
  externalActionNonce?: number;
}

const formatUGX = (val: any, dashIfZero = true): string => {
  const num = Number(val || 0);
  if (dashIfZero && num === 0) return '-';
  return `UGX ${num.toLocaleString()}`;
};

const formatAmount = (val: any): string => {
  const num = Number(val || 0);
  if (!val || isNaN(num) || num === 0) return '-';
  return num.toLocaleString();
};

const formatDate = (val: any): string => {
  if (!val) return '-';
  const str = String(val).trim();
  if (!str) return '-';
  return str.slice(0, 10);
};

const formatPrintTimestamp = (date: Date = new Date()): string => {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Africa/Kampala',
    }).formatToParts(date);
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((p) => p.type === type)?.value || '';
    return `${get('day')} ${get('month')} ${get('year')}, ${get('hour')}:${get('minute')}`;
  } catch {
    return `${date.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })}, ${date.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })}`;
  }
};

export const BankWorkspace: React.FC<BankWorkspaceProps> = ({
  bankName,
  currentUser,
  onBack,
  externalAction,
  externalActionNonce,
}) => {
  const [mortgages, setMortgages] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [selectedImportFile, setSelectedImportFile] = useState<File | null>(null);
  const excelFileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedRecordForEdit, setSelectedRecordForEdit] = useState<any | null>(null);
  const [selectedRecordForView, setSelectedRecordForView] = useState<any | null>(null);
  const { userPermissions, selectedBranchFilter, branches } = useApp();
  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const isStrictSuper = isStrictSuperAdmin(effectiveUser);
  const isGlobalAdmin = isUserAdmin(effectiveUser);
  const isBranchScopedViewer = isBranchScopedMortgageViewer(effectiveUser);
  const assignedBranchMeta = useMemo(
    () => resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName),
    [effectiveUser?.branchId, effectiveUser?.branchName]
  );
  const activeBranchId = isBranchScopedViewer
    ? assignedBranchMeta.id
    : userPermissions?.canViewAllBranches
    ? selectedBranchFilter || 'all'
    : effectiveUser?.branchId || 'all';
  const activeBranchName = isBranchScopedViewer
    ? assignedBranchMeta.name
    : branches?.find((b) => b.id === activeBranchId)?.name || effectiveUser?.branchName;
  const canImportMortgages = !isBranchScopedViewer && canUserImportMortgages(effectiveUser, userPermissions);
  const canViewPortfolioValue = canViewTotalPortfolioValue(effectiveUser);
  const isFinanceAssistant = isAdminFinanceAssistant(effectiveUser);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [cloudRlsNotice, setCloudRlsNotice] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'table' | 'cards'>('table');
  const [workspaceTab, setWorkspaceTab] = useState<'register' | 'report'>('register');
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const isCentenary = isCentenaryBank(bankName);
  const isDedicatedBank = hasIndependentModule(bankName);
  const isRestrictedBankForUser = !hasEffectiveMortgageBankAccess(effectiveUser, bankName);

  // Server-side lightweight pagination state for active bank register
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(25);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [centenarySummary, setCentenarySummary] = useState<{
    totalCount: number;
    totalLoan: number;
    totalDisbursements: number;
    totalLegalFees: number;
    totalVat: number;
    totalGrandTotal: number;
    branches: string[];
  }>({
    totalCount: 0,
    totalLoan: 0,
    totalDisbursements: 0,
    totalLegalFees: 0,
    totalVat: 0,
    totalGrandTotal: 0,
    branches: [],
  });
  const [isHydratingRecord, setIsHydratingRecord] = useState<boolean>(false);
  const useServerBankPagination = workspaceTab === 'register' && viewMode === 'table';
  const useServerCentenaryPagination = isCentenary && viewMode === 'table';

  const hydrateFullRecord = async (record: any): Promise<any> => {
    if (!record?._isLightweightSummary || !record?.id) return record;
    setIsHydratingRecord(true);
    try {
      const full = await MortgageService.fetchMortgageById(String(record.id), bankName, effectiveUser);
      if (full) {
        return { ...record, ...full, _isLightweightSummary: false };
      }
      return record;
    } finally {
      setIsHydratingRecord(false);
    }
  };

  const handleInspectRecord = async (record: any) => {
    setSelectedRecordForView(record);
    if (record?._isLightweightSummary && record?.id) {
      const full = await hydrateFullRecord(record);
      setSelectedRecordForView((curr: any) =>
        curr && String(curr.id) === String(record.id) ? full : curr
      );
    }
  };

  const handleEditRequest = async (record: any) => {
    if (!canUserModifyMortgage(effectiveUser, record)) {
      const assigned = effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch';
      showCleanMessage(
        `View-Only Access: You can only edit mortgages belonging to your assigned branch (${assigned}).`,
        'warning'
      );
      return;
    }
    const hydrated = await hydrateFullRecord(record);
    setSelectedRecordForEdit(hydrated);
  };

  const handleDeleteRecord = async (record: any) => {
    if (!canUserModifyMortgage(effectiveUser, record)) {
      const assigned = effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch';
      showCleanMessage(
        `View-Only Access: You can only delete mortgages belonging to your assigned branch (${assigned}).`,
        'warning'
      );
      setConfirmDeleteId(null);
      return;
    }
    setDeletingId(String(record.id));
    try {
      const ok = await MortgageService.deleteMortgage(record.id, effectiveUser, record);
      if (ok) {
        showCleanMessage('Mortgage record deleted from register.', 'success');
        setConfirmDeleteId(null);
        setSelectedRecordForView((prev: any) => (prev?.id === record.id ? null : prev));
        setMortgages((prev) => prev.filter((item) => String(item.id) !== String(record.id)));
        setTotalCount((prev) => Math.max(0, prev - 1));
        if (useServerBankPagination) {
          loadBankData(page, pageSize);
        }
      } else {
        showCleanMessage('Could not delete mortgage record. Please verify permissions or connection.', 'error');
      }
    } catch (err: any) {
      console.error('Mortgage delete error:', err);
      showCleanMessage(err?.message || 'Failed to delete mortgage record.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  // 1. Filter state hook for search query, month, branch, department, status, and assigned lawyer ID
  const [filters, setFilters] = useState<MortgageFilters>({
    search: '',
    month: '',
    branch: '',
    department: '',
    status: '',
    lawyerId: ''
  });

  // 2. Lawyers list for advocate filtering dropdown
  const [lawyersList, setLawyersList] = useState<any[]>([]);

  // Debounced search query for server-side pagination
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(filters.search || '');
    }, 250);
    return () => clearTimeout(timer);
  }, [filters.search]);

  // Reset to page 1 when bank or filters change
  useEffect(() => {
    setPage(1);
  }, [bankName, debouncedSearch, filters.month, filters.branch, filters.status, filters.department, filters.lawyerId, pageSize, viewMode]);

  useEffect(() => {
    console.log('[BankWorkspace] Mounted for bank:', bankName);
    setWorkspaceTab('register');
  }, [bankName]);

  useEffect(() => {
    if (useServerBankPagination) {
      loadBankData(page, pageSize);
    } else {
      loadBankData();
    }
  }, [
    bankName,
    effectiveUser?.id,
    effectiveUser?.roleId,
    activeBranchId,
    isRestrictedBankForUser,
    useServerBankPagination,
    workspaceTab,
    viewMode,
    page,
    pageSize,
    debouncedSearch,
    filters.month,
    filters.branch,
    filters.status,
    filters.department,
    filters.lawyerId,
  ]);

  useEffect(() => {
    if (!externalActionNonce) return;
    if (externalAction === 'add') {
      if (canAddInActiveBranchView) {
        setIsImportModalOpen(false);
        setIsModalOpen(true);
      } else {
        showCleanMessage(addDisabledTooltip, 'warning');
      }
    } else if (externalAction === 'import') {
      if (canImportMortgages) {
        setIsModalOpen(false);
        setIsImportModalOpen(true);
      } else {
        setIsImportModalOpen(false);
        showCleanMessage(
          'Access Denied: Bulk mortgage import requires a Super Admin role or explicit Mortgage Import permission.',
          'warning'
        );
      }
    } else if (externalAction === 'workspace') {
      setIsModalOpen(false);
      setIsImportModalOpen(false);
    }
  }, [externalAction, externalActionNonce, canImportMortgages]);

  useEffect(() => {
    async function loadLawyers() {
      try {
        const { data } = await safePbGetFullList<any>('users', {
          pageSize: 150,
          cacheTtlMs: 120000,
        });
        if (Array.isArray(data) && data.length > 0) {
          setLawyersList(
            data
              .map((u: any) => ({
                id: u.id,
                full_name: u.full_name || u.name || u.email || 'Firm Advocate',
                name: u.name || u.full_name || u.email || 'Firm Advocate',
                role: u.role,
                email: u.email,
              }))
              .sort((a, b) => a.full_name.localeCompare(b.full_name))
          );
        }
      } catch (err) {
        console.warn('Notice loading lawyers for filter bar:', err);
      }
    }
    loadLawyers();
  }, []);

  const loadBankData = async (
    targetPage: number = page,
    targetPageSize: number = pageSize,
    forceRefresh: boolean = false
  ) => {
    if (isRestrictedBankForUser) {
      setMortgages([]);
      setTotalCount(0);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      if (useServerBankPagination) {
        const activeFilters = {
          search: debouncedSearch,
          month: filters.month,
          branch: filters.branch,
          status: filters.status,
          department: filters.department,
          lawyerId: filters.lawyerId,
        };
        const pageResult = await MortgageService.fetchBankMortgagesPage(
          bankName,
          targetPage,
          targetPageSize,
          activeFilters,
          {
            forceRefresh,
            userProfile: effectiveUser,
            branchId: activeBranchId,
            branchName: activeBranchName,
          }
        );
        setMortgages(pageResult.data || []);
        setTotalCount(pageResult.count || 0);
        setCentenarySummary(pageResult.summary);
      } else {
        const data = await MortgageService.fetchMortgages(bankName, effectiveUser, {
          branchId: activeBranchId,
          branchName: activeBranchName,
          forceRefresh,
        });
        setMortgages(data || []);
        setTotalCount((data || []).length);
      }
    } catch (err) {
      console.error('Error loading bank data:', err);
      setMortgages([]);
      setTotalCount(0);
    } finally {
      setLoading(false);
    }
  };

  const branchOptions = useMemo(() => {
    if (isBranchScopedViewer) {
      const set = new Set<string>([assignedBranchMeta.name]);
      mortgages.forEach((m) => {
        const bankBr = String(
          m.bank_branch_station || m.bank_branch || m.client_branch_location || m.branch || ''
        ).trim();
        if (bankBr && bankBr !== '-' && !isFirmBranchName(bankBr)) {
          set.add(bankBr);
        }
      });
      return Array.from(set).sort((a, b) => a.localeCompare(b));
    }
    const canonical = [
      'Kampala Central (Head Office)',
      'Fort Portal Regional Office',
      'Mbarara Regional Office',
      'Masaka Regional Office',
      'Jinja Regional Office',
      'Gulu Regional Office',
      'Masindi Regional Office',
    ];
    const set = new Set<string>(canonical);
    if (effectiveUser?.branchName) set.add(effectiveUser.branchName);
    centenarySummary.branches.forEach((br) => {
      if (br && br !== '-') set.add(br);
    });
    mortgages.forEach((m) => {
      const bankBr = String(
        m.bank_branch_station || m.bank_branch || m.client_branch_location || m.branch || ''
      ).trim();
      const firmBr = String(m.firm_branch_station || m.branch_name || '').trim();
      if (bankBr && bankBr !== '-') set.add(bankBr);
      if (firmBr && firmBr !== '-') set.add(firmBr);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [mortgages, centenarySummary.branches, effectiveUser?.branchName, isBranchScopedViewer, assignedBranchMeta.name]);

  const canAddInActiveBranchView = useMemo(() => {
    if (isBranchScopedViewer) return false;
    if (isGlobalAdmin) return true;
    if (!filters.branch || filters.branch === 'ALL') return true;
    if (!isFirmBranchName(filters.branch)) return true;
    return canUserModifyMortgage(effectiveUser, {
      firm_branch_station: filters.branch,
      branch_name: filters.branch,
      branch: filters.branch,
    });
  }, [isBranchScopedViewer, isGlobalAdmin, filters.branch, effectiveUser]);

  const addDisabledTooltip = isBranchScopedViewer
    ? 'View-Only Access: Granted access permits viewing records only.'
    : !canAddInActiveBranchView
    ? `View-Only Mode: Creating records is disabled while viewing ${filters.branch}. Switch to ${effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch'} or All Branches.`
    : 'Register a new mortgage file';

  // 3. Filtered mortgages logic against fetched records (covering all bank/branch/client aliases)
  const filteredMortgages = useMemo(() => {
    return mortgages.filter((m) => {
      const searchQ = (filters.search || '').trim().toLowerCase();
      const matchesSearch =
        !searchQ ||
        m.client_name?.toLowerCase().includes(searchQ) ||
        m.borrower_name?.toLowerCase().includes(searchQ) ||
        m.mortgagor_name?.toLowerCase().includes(searchQ) ||
        m.title_deed_no?.toLowerCase().includes(searchQ) ||
        m.property_description?.toLowerCase().includes(searchQ) ||
        m.file_number?.toLowerCase().includes(searchQ) ||
        m.rim_no?.toLowerCase().includes(searchQ) ||
        m.bank_branch_station?.toLowerCase().includes(searchQ) ||
        m.bank_branch?.toLowerCase().includes(searchQ) ||
        m.client_branch_location?.toLowerCase().includes(searchQ) ||
        m.branch?.toLowerCase().includes(searchQ) ||
        m.firm_branch_station?.toLowerCase().includes(searchQ) ||
        m.branch_name?.toLowerCase().includes(searchQ) ||
        m.month_sheet?.toLowerCase().includes(searchQ) ||
        m.source_sheet?.toLowerCase().includes(searchQ) ||
        m.department?.toLowerCase().includes(searchQ) ||
        m.assigned_lawyer_name?.toLowerCase().includes(searchQ) ||
        m.comments?.toLowerCase().includes(searchQ) ||
        m.customer_cif?.toLowerCase().includes(searchQ) ||
        m.facility_reference?.toLowerCase().includes(searchQ) ||
        m.relationship_manager?.toLowerCase().includes(searchQ) ||
        m.baroda_account_no?.toLowerCase().includes(searchQ) ||
        m.sanction_letter_ref?.toLowerCase().includes(searchQ) ||
        m.ura_prn?.toLowerCase().includes(searchQ) ||
        m.kcb_customer_id?.toLowerCase().includes(searchQ) ||
        m.panel_instruction_no?.toLowerCase().includes(searchQ) ||
        m.instrument_number?.toLowerCase().includes(searchQ);

      const matchesMonth = (() => {
        if (!filters.month) return true;
        const targetFull = filters.month.toLowerCase();
        const targetShort = targetFull.slice(0, 3);
        const ms = String(m.month_sheet || '').trim().toLowerCase();
        const ss = String(m.source_sheet || '').trim().toLowerCase();
        return (
          ms === targetFull ||
          ms === targetShort ||
          ss === targetFull ||
          ss === targetShort ||
          ss.includes(targetFull)
        );
      })();

      const matchesBranch = (() => {
        if (!filters.branch || filters.branch === 'ALL') return true;
        const target = filters.branch.trim().toLowerCase();
        const bankBranch = String(
          m.bank_branch_station || m.bank_branch || m.client_branch_location || m.branch || ''
        )
          .trim()
          .toLowerCase();
        const firmBranch = String(m.firm_branch_station || m.branch_name || '')
          .trim()
          .toLowerCase();

        const bankMatch =
          Boolean(bankBranch) &&
          (bankBranch === target || bankBranch.includes(target) || target.includes(bankBranch));
        const firmMatch =
          Boolean(firmBranch) &&
          (firmBranch === target || firmBranch.includes(target) || target.includes(firmBranch));

        if (bankMatch || firmMatch) return true;

        if (isFirmBranchName(filters.branch)) {
          const targetBranchId = resolveBranchId(undefined, filters.branch);
          const rowFirmLabel =
            firmBranch || (isFirmBranchName(m.branch) ? String(m.branch).trim().toLowerCase() : '');
          const rowBranchId =
            m.branch_id || m.branchId
              ? resolveBranchId(m.branch_id || m.branchId, rowFirmLabel)
              : rowFirmLabel
              ? resolveBranchId(undefined, rowFirmLabel)
              : '';
          return Boolean(targetBranchId && rowBranchId && targetBranchId === rowBranchId);
        }

        return false;
      })();

      const matchesDept =
        !filters.department ||
        filters.department === 'ALL' ||
        m.department === filters.department;

      const matchesStatus =
        !filters.status ||
        filters.status === 'ALL' ||
        (m.status || '').toLowerCase() === filters.status.toLowerCase();

      const matchesLawyer =
        !filters.lawyerId ||
        filters.lawyerId === 'ALL' ||
        String(m.assigned_lawyer_id || '') === String(filters.lawyerId);

      return matchesSearch && matchesMonth && matchesBranch && matchesDept && matchesStatus && matchesLawyer;
    });
  }, [mortgages, filters]);

  const totalValue = useMemo(() => {
    if (useServerBankPagination && centenarySummary.totalLoan > 0) {
      return centenarySummary.totalLoan;
    }
    return mortgages.reduce((acc, curr) => acc + (Number(curr.loan_amount) || 0), 0);
  }, [useServerBankPagination, centenarySummary.totalLoan, mortgages]);

  const filteredTotals = useMemo(() => {
    if (useServerBankPagination) {
      return {
        loan: centenarySummary.totalLoan,
        disbursements: centenarySummary.totalDisbursements,
        legalFees: centenarySummary.totalLegalFees,
        vat: centenarySummary.totalVat,
        grandTotal: centenarySummary.totalGrandTotal,
      };
    }
    return filteredMortgages.reduce(
      (acc, m) => {
        acc.loan += Number(m.loan_amount || 0);
        acc.disbursements += Number(m.total_disbursements || 0);
        acc.legalFees += Number(m.legal_fees || 0);
        acc.vat += Number(m.vat_18 ?? m.vat ?? 0);
        acc.grandTotal += Number(m.grand_total || 0);
        return acc;
      },
      { loan: 0, disbursements: 0, legalFees: 0, vat: 0, grandTotal: 0 }
    );
  }, [useServerBankPagination, centenarySummary, filteredMortgages]);

  const displayedMortgages = useMemo(() => {
    if (useServerBankPagination) return mortgages;
    const from = (page - 1) * pageSize;
    return filteredMortgages.slice(from, from + pageSize);
  }, [useServerBankPagination, mortgages, filteredMortgages, page, pageSize]);

  const activeTotalCount = useServerBankPagination ? totalCount : filteredMortgages.length;
  const activeTotalPages = Math.max(1, Math.ceil(activeTotalCount / pageSize));
  const activeStartIndex = activeTotalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const activeEndIndex = Math.min(page * pageSize, activeTotalCount);

  const [printedTimestamp, setPrintedTimestamp] = useState<string>(() =>
    formatPrintTimestamp()
  );

  useEffect(() => {
    const updateTimestamp = () => setPrintedTimestamp(formatPrintTimestamp());
    window.addEventListener('beforeprint', updateTimestamp);
    return () => window.removeEventListener('beforeprint', updateTimestamp);
  }, []);

  const handlePrint = () => {
    flushSync(() => {
      setPrintedTimestamp(formatPrintTimestamp());
    });
    window.print();
  };

  const reportPeriodTitle = useMemo(() => {
    const years = Array.from(
      new Set(
        (filteredMortgages.length > 0 ? filteredMortgages : mortgages)
          .map((m) => Number(m.record_year))
          .filter((y) => !isNaN(y) && y > 1900)
      )
    ).sort((a, b) => a - b);

    const yearLabel =
      years.length === 1
        ? String(years[0])
        : years.length > 1
        ? `${years[0]}–${years[years.length - 1]}`
        : String(new Date().getFullYear());

    if (filters.month && filters.month.trim()) {
      return `${filters.month.trim().toUpperCase()} ${yearLabel}`;
    }

    const distinctMonths = Array.from(
      new Set(
        filteredMortgages
          .map((m) => String(m.month_sheet || '').trim())
          .filter(Boolean)
      )
    );

    if (distinctMonths.length === 1) {
      return `${distinctMonths[0].toUpperCase()} ${yearLabel}`;
    }

    return `ALL MONTHS ${yearLabel}`;
  }, [filters.month, filteredMortgages, mortgages]);

  const activeLawyerName = useMemo(() => {
    if (!filters.lawyerId || filters.lawyerId === 'ALL') return '';
    const found = lawyersList.find((l) => String(l.id) === String(filters.lawyerId));
    return found?.full_name || found?.name || found?.email || 'Selected Advocate';
  }, [filters.lawyerId, lawyersList]);

  if (isRestrictedBankForUser) {
    return (
      <div className="p-6 max-w-3xl mx-auto w-full min-h-[400px] flex items-center justify-center">
        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-8 text-center shadow-sm space-y-4 w-full">
          <div className="w-12 h-12 mx-auto rounded-full bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-center justify-center text-amber-600 dark:text-amber-400">
            <Lock className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              Bank Portfolio Access Restricted
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Access to {bankName} is not enabled for your account.
            </p>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition cursor-pointer"
          >
            Back to Mortgage Portfolios
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mortgage-print-root p-3 sm:p-5 lg:p-6 max-w-[1600px] mx-auto space-y-4 sm:space-y-5 w-full min-w-0 h-full min-h-[500px]">
      <style>{`
        @media print {
          @page {
            size: A4 landscape;
            margin: 8mm 10mm;
          }
          html, body {
            background: #ffffff !important;
            margin: 0 !important;
            padding: 0 !important;
            width: 100% !important;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .no-print,
          .kpi-summary-cards {
            display: none !important;
          }
          .print-only {
            display: block !important;
          }
          .mortgage-print-root {
            padding: 0 !important;
            margin: 0 !important;
            max-width: 100% !important;
            width: 100% !important;
          }
          .mortgage-print-table-wrap {
            overflow: visible !important;
            max-width: 100% !important;
            width: 100% !important;
            border: none !important;
            box-shadow: none !important;
          }
          .mortgage-print-table {
            width: 100% !important;
            min-width: 0 !important;
            max-width: 100% !important;
            table-layout: fixed !important;
            font-size: 8.5pt !important;
            border-collapse: collapse !important;
          }
          .mortgage-print-logo {
            max-height: 48px !important;
            width: auto !important;
            object-fit: contain !important;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .mortgage-print-table thead {
            display: table-header-group;
          }
          .mortgage-print-table tr,
          .mortgage-print-totals-row {
            break-inside: avoid;
            page-break-inside: avoid;
          }
          .mortgage-print-totals-row td {
            border-top: 2px solid #1e3a8a !important;
            background-color: #f8fafc !important;
            font-weight: 700 !important;
          }
          .mortgage-print-table th,
          .mortgage-print-table td {
            font-size: 8.5pt !important;
            line-height: 1.3 !important;
            padding: 4px 6px !important;
            border-bottom: 1px solid #cbd5e1 !important;
            vertical-align: top !important;
          }
          .mortgage-print-table th {
            white-space: normal !important;
            overflow: visible !important;
            text-overflow: clip !important;
            word-break: break-word !important;
            font-size: 8pt !important;
            font-weight: 700 !important;
            background-color: #f8fafc !important;
            color: #334155 !important;
          }
          .mortgage-print-table td.print-col-text {
            white-space: normal !important;
            overflow: visible !important;
            text-overflow: clip !important;
            word-break: break-word !important;
            overflow-wrap: break-word !important;
            text-align: left !important;
          }
          .mortgage-print-table th.print-col-num,
          .mortgage-print-table td.print-col-num {
            white-space: nowrap !important;
            overflow: visible !important;
            text-overflow: clip !important;
            text-align: right !important;
          }
          .mortgage-print-table thead tr th:nth-child(1),
          .mortgage-print-table tbody tr:not(.mortgage-print-totals-row) td:nth-child(1) { width: 4% !important; text-align: center !important; }
          .mortgage-print-table thead tr th:nth-child(2),
          .mortgage-print-table tbody tr:not(.mortgage-print-totals-row) td:nth-child(2) { width: 8.5% !important; }
          .mortgage-print-table thead tr th:nth-child(3),
          .mortgage-print-table tbody tr:not(.mortgage-print-totals-row) td:nth-child(3) { width: 10% !important; }
          .mortgage-print-table thead tr th:nth-child(4),
          .mortgage-print-table tbody tr:not(.mortgage-print-totals-row) td:nth-child(4) { width: 15.5% !important; }
          .mortgage-print-table thead tr th:nth-child(5),
          .mortgage-print-table tbody tr:not(.mortgage-print-totals-row) td:nth-child(5) { width: 9% !important; }
          .mortgage-print-table thead tr th:nth-child(6),
          .mortgage-print-table tbody tr:not(.mortgage-print-totals-row) td:nth-child(6) { width: 21% !important; }
          .mortgage-print-table thead tr th:nth-child(7),
          .mortgage-print-table tbody tr:not(.mortgage-print-totals-row) td:nth-child(7) { width: 10.5% !important; }
          .mortgage-print-table thead tr th:nth-child(8),
          .mortgage-print-table tbody tr:not(.mortgage-print-totals-row) td:nth-child(8) { width: 10.5% !important; }
          .mortgage-print-table thead tr th:nth-child(9),
          .mortgage-print-table tbody tr:not(.mortgage-print-totals-row) td:nth-child(9) { width: 11% !important; }
        }
      `}</style>

      {/* Formal Print-Only Firm Logo & Monthly Report Header */}
      <div className="hidden print:block print-only pb-2.5 mb-3 border-b-2 border-[#1e3a8a]">
        <div className="flex items-center gap-3.5">
          <img
            src="/assets/logo.png"
            alt="Muhumuza-Kiiza Advocates & Legal Consultants"
            className="mortgage-print-logo shrink-0"
            style={{
              maxHeight: '48px',
              objectFit: 'contain',
              WebkitPrintColorAdjust: 'exact',
              printColorAdjust: 'exact',
            }}
            onError={(e) => {
              const target = e.currentTarget;
              if (!target.src.endsWith('/logo.png')) {
                target.src = '/logo.png';
              }
            }}
          />

          <div className="min-w-0 flex-1">
            <h1
              className="font-bold uppercase tracking-wide leading-tight"
              style={{ fontSize: '14pt', color: '#1e3a8a' }}
            >
              MUHUMUZA-KIIZA ADVOCATES &amp; LEGAL CONSULTANTS
            </h1>
            <h2
              className="font-semibold uppercase tracking-wide mt-0.5 leading-snug"
              style={{ fontSize: '11pt', color: '#374151' }}
            >
              MONTHLY MORTGAGE REGISTER — {reportPeriodTitle}
            </h2>
          </div>
        </div>

        {/* Compact 2-Column Filter Context & Print Timestamp Metadata Bar */}
        <div className="mt-2.5 pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-[8.5pt] text-slate-700">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-slate-50">
              <span className="font-semibold text-slate-500">Station:</span>
              <span className="font-semibold text-slate-900">
                {currentUser?.branchName || 'All Branch Stations'}
              </span>
            </span>
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-slate-50">
              <span className="font-semibold text-slate-500">Bank Portfolio:</span>
              <span className="font-semibold text-slate-900">{bankName}</span>
            </span>
            {filters.department && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-slate-50">
                <span className="font-semibold text-slate-500">Dept:</span>
                <span className="font-semibold text-slate-900">{filters.department}</span>
              </span>
            )}
            {activeLawyerName && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-slate-50">
                <span className="font-semibold text-slate-500">Advocate:</span>
                <span className="font-semibold text-slate-900">{activeLawyerName}</span>
              </span>
            )}
            {filters.search && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-slate-50">
                <span className="font-semibold text-slate-500">Filter:</span>
                <span className="font-semibold text-slate-900">&ldquo;{filters.search}&rdquo;</span>
              </span>
            )}
          </div>

          <div className="text-right shrink-0 text-slate-700">
            <span className="font-semibold text-slate-500">Date Printed:</span>{' '}
            <span className="font-semibold text-slate-900">{printedTimestamp}</span>
          </div>
        </div>
      </div>

      {/* Header with Back Button & Record Action */}
      <div className="no-print flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 bg-white dark:bg-[#1D232A] p-5 sm:p-6 rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_2px_rgba(29,45,62,0.04)] w-full min-w-0">
        <div className="flex flex-wrap items-center gap-3 sm:gap-4 min-w-0">
          <button
            onClick={onBack}
            className="px-3 py-1.5 rounded-md border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-xs sm:text-sm font-medium flex items-center gap-1.5 transition shrink-0 cursor-pointer"
          >
            <span>←</span>
            <span>Back to Portfolios</span>
          </button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg sm:text-xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] truncate">{bankName}</h1>
              <span className="text-xs text-[#0070F2] dark:text-[#4DB1FF] font-semibold whitespace-nowrap tabular-nums">
                · {useServerBankPagination
                  ? `${totalCount.toLocaleString()} Total Records`
                  : `${mortgages.length.toLocaleString()} Files Loaded`}
              </span>
            </div>
            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
              Active Securities &amp; 19-Column Mortgage Register ·{' '}
              {isGlobalAdmin
                ? 'Unrestricted Firm-Wide Custody'
                : `Station: ${effectiveUser?.branchName || currentUser?.branchName || 'All Branch Stations'}`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full lg:w-auto lg:justify-end">
          {canViewPortfolioValue && (
            <div className="text-left sm:text-right sm:border-r sm:border-[#E5E8EC] dark:sm:border-[#2E3742] sm:pr-4 mr-auto lg:mr-0">
              <span className="text-xs text-[#556B82] dark:text-[#8A9DB2] block">Total Portfolio Value</span>
              <span className="text-sm font-bold text-[#0070F2] dark:text-[#4DB1FF] font-mono tabular-nums whitespace-nowrap">
                {totalValue > 0 ? `UGX ${(totalValue / 1e9).toFixed(2)}B` : 'UGX 0'}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={handlePrint}
            className="px-3.5 py-2 bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-[#1D2D3E] dark:text-[#EAECEE] rounded-md text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF]" />
            <span>Print Monthly Report</span>
          </button>

          {canImportMortgages && (
            <>
              <input
                ref={excelFileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={(e) => {
                  const picked = e.target.files?.[0] || null;
                  e.target.value = '';
                  if (picked) {
                    setSelectedImportFile(picked);
                    setIsImportModalOpen(true);
                  }
                }}
              />
              <button
                type="button"
                onClick={() => excelFileInputRef.current?.click()}
                className="px-3.5 py-2 bg-[#188918] hover:bg-[#147214] text-white rounded-md text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Import Excel</span>
              </button>
            </>
          )}

          <button
            type="button"
            disabled={!canAddInActiveBranchView}
            title={addDisabledTooltip}
            onClick={() => setIsModalOpen(true)}
            className="px-4 py-2 bg-[#0070F2] hover:bg-[#0057D2] active:bg-[#0040B0] text-white rounded-md text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 cursor-pointer"
          >
            <span>+</span>
            <span>{canAddInActiveBranchView ? 'Add Mortgage File' : 'Add Mortgage (View-Only)'}</span>
          </button>
        </div>
      </div>

      {/* Dedicated Bank Module Switcher for I&M Bank, Bank of Baroda, and KCB */}
      {isDedicatedBank && (
        <div className="no-print flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 px-5 py-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs">
          <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-1">
            <button
              type="button"
              onClick={() => setWorkspaceTab('register')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                workspaceTab === 'register'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs border border-slate-200/80 dark:border-slate-700'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Portfolio Register ({useServerBankPagination ? totalCount.toLocaleString() : mortgages.length.toLocaleString()})
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceTab('report')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                workspaceTab === 'report'
                  ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-2xs border border-slate-200/80 dark:border-slate-700'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {bankName} Dedicated Report Module
            </button>
          </div>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Independent form &amp; analytics module active for {bankName}
          </span>
        </div>
      )}

      {!isGlobalAdmin && (
        <div className="no-print bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
            <span>
              <strong>
                {isFinanceAssistant ? 'Admin & Finance Assistant' : 'Branch Custody Mode'}:
              </strong>{' '}
              View-only across external branches &middot; Create, edit, and delete enabled strictly for{' '}
              <strong>{effectiveUser?.branchName || currentUser?.branchName || 'your assigned station'}</strong>.
            </span>
          </div>
        </div>
      )}

      {/* Central Database Non-Blocking Sync Notice */}
      {cloudRlsNotice && (
        <div className="no-print bg-amber-50 border border-amber-300 rounded-xl p-4 text-xs text-amber-950 shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-amber-900">
                  Central Database Sync Notice
                </p>
                <p className="text-amber-800 mt-0.5">
                  {cloudRlsNotice}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCloudRlsNotice(null)}
              className="p-1 text-amber-700 hover:text-amber-950 rounded-lg hover:bg-amber-100 transition shrink-0"
              aria-label="Dismiss notice"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {isDedicatedBank && workspaceTab === 'report' ? (
        isIMBank(bankName) ? (
          <IMBankReportModule records={mortgages} onInspectRecord={setSelectedRecordForView} />
        ) : isBarodaBank(bankName) ? (
          <BarodaReportModule records={mortgages} onInspectRecord={setSelectedRecordForView} />
        ) : (
          <KCBReportModule records={mortgages} onInspectRecord={setSelectedRecordForView} />
        )
      ) : (
      <>
      {/* Mortgage Filter Bar */}
      <div className="no-print">
        <MortgageFilterBar
          filters={filters}
          onChange={setFilters}
          lawyers={lawyersList}
          branches={branchOptions}
          canAdd={canAddInActiveBranchView}
          addDisabledReason={addDisabledTooltip}
          onOpenAddModal={() => setIsModalOpen(true)}
        />
      </div>

      {/* Filtered Summary Strip (Screen only; hidden when printing) */}
      {(!loading || useServerBankPagination) && (useServerBankPagination ? totalCount > 0 : mortgages.length > 0) && (
        <div
          className={`no-print kpi-summary-cards grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 ${
            canViewPortfolioValue ? 'lg:grid-cols-5' : 'lg:grid-cols-3'
          } gap-3.5 w-full min-w-0`}
        >
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-4 sm:p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)] min-w-0">
            <span className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] block">
              {useServerBankPagination ? 'Total Records' : 'Showing Files'}
            </span>
            <span className="text-base font-bold text-[#1D2D3E] dark:text-[#EAECEE] font-mono tabular-nums truncate block mt-1">
              {useServerBankPagination ? (
                <>
                  {mortgages.length}{' '}
                  <span className="text-xs font-normal text-[#556B82] dark:text-[#8A9DB2]">/ {totalCount.toLocaleString()}</span>
                </>
              ) : (
                <>
                  {filteredMortgages.length}{' '}
                  <span className="text-xs font-normal text-[#556B82] dark:text-[#8A9DB2]">/ {mortgages.length}</span>
                </>
              )}
            </span>
          </div>
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-4 sm:p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)] min-w-0">
            <span className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] block">Loan Facilities</span>
            <span className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] font-mono tabular-nums truncate block mt-1">
              UGX {filteredTotals.loan.toLocaleString()}
            </span>
          </div>
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-4 sm:p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)] min-w-0">
            <span className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] block">Total Disbursements</span>
            <span className="text-sm font-bold text-[#C35500] dark:text-[#FFAC4B] font-mono tabular-nums truncate block mt-1">
              UGX {filteredTotals.disbursements.toLocaleString()}
            </span>
          </div>
          {canViewPortfolioValue && (
            <>
              <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-4 sm:p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)] min-w-0">
                <span className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] block">Legal Fees + 18% VAT</span>
                <span className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] font-mono tabular-nums truncate block mt-1">
                  UGX {(filteredTotals.legalFees + filteredTotals.vat).toLocaleString()}
                </span>
              </div>
              <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-4 sm:p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)] min-w-0 sm:col-span-2 md:col-span-1">
                <span className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] block">Grand Total Billed</span>
                <span className="text-sm font-bold text-[#0070F2] dark:text-[#4DB1FF] font-mono tabular-nums truncate block mt-1">
                  UGX {filteredTotals.grandTotal.toLocaleString()}
                </span>
              </div>
            </>
          )}
        </div>
      )}

      {/* Full Register Container (Table + All-Fields Cards View) */}
      <div className="mortgage-print-table-wrap bg-white dark:bg-[#1D232A] print:bg-white rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden w-full min-w-0">
        {(useServerBankPagination || (!loading && filteredMortgages.length > 0)) && (
          <div className="no-print px-5 py-3 bg-[#F5F6F7] dark:bg-[#171C22] border-b border-[#D9DFE6] dark:border-[#2E3742] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-[#EBEEF2] dark:bg-[#171C22] p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                    viewMode === 'table'
                      ? 'bg-[#0070F2] text-white shadow-xs'
                      : 'text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" />
                  <span>Spreadsheet Table</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('cards')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                    viewMode === 'cards'
                      ? 'bg-[#0070F2] text-white shadow-xs'
                      : 'text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>All-Fields Cards</span>
                </button>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 hidden sm:inline">
                {useServerCentenaryPagination
                  ? 'Paginated Lightweight Register · Click any row to load all 19 fields'
                  : 'Paginated Register · Click any row to inspect or edit all 19 fields'}
              </span>
            </div>

            {viewMode === 'table' && !useServerCentenaryPagination && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => tableScrollRef.current?.scrollBy({ left: -280, behavior: 'smooth' })}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-300 transition"
                  title="Scroll table left"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Left</span>
                </button>
                <button
                  type="button"
                  onClick={() => tableScrollRef.current?.scrollBy({ left: 280, behavior: 'smooth' })}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-300 transition"
                  title="Scroll table right"
                >
                  <span>Right</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}

        {useServerCentenaryPagination ? (
          <>
            <MortgageRegisterTable
              records={mortgages}
              loading={loading}
              page={page}
              pageSize={pageSize}
              totalCount={totalCount}
              onPageChange={(nextPage) => setPage(nextPage)}
              onPageSizeChange={(nextSize) => {
                setPageSize(nextSize);
                setPage(1);
              }}
              onInspectRecord={handleInspectRecord}
              onEditRecord={handleEditRequest}
              onDeleteRecord={(record) => {
                setConfirmDeleteId(String(record.id));
                handleInspectRecord(record);
              }}
              canModifyRecord={(record) => canUserModifyMortgage(effectiveUser, record)}
              viewOnlyBranchLabel={
                effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch'
              }
              printTotals={{
                loan: filteredTotals.loan,
                grandTotal: filteredTotals.grandTotal,
              }}
              emptyState={
                <div className="py-6 space-y-3">
                  <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                    No Mortgage Files Found
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                    There are currently no mortgage or security files recorded under {bankName} matching your search filter.
                  </p>
                  <div className="no-print flex items-center justify-center gap-2.5 pt-1">
                    {canImportMortgages && (
                      <button
                        type="button"
                        onClick={() => excelFileInputRef.current?.click()}
                        className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>Import Excel</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!canAddInActiveBranchView}
                      title={addDisabledTooltip}
                      onClick={() => setIsModalOpen(true)}
                      className="px-4 py-2 bg-[#0070F2] hover:bg-[#0057D2] text-white rounded-md text-xs font-semibold disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      {canAddInActiveBranchView ? '+ Add Mortgage File' : 'Add Mortgage (View-Only)'}
                    </button>
                  </div>
                </div>
              }
            />
            <div className="hidden print:block print-only mt-3 pt-2 border-t border-slate-300 text-[8.5pt] text-slate-600">
              <div className="flex items-center justify-between">
                <span>
                  MUHUMUZA-KIIZA ADVOCATES &amp; LEGAL CONSULTANTS · {bankName} ({reportPeriodTitle})
                </span>
                <span>
                  Date Printed: <strong className="text-slate-900">{printedTimestamp}</strong>
                </span>
              </div>
            </div>
          </>
        ) : loading ? (
          <div className="p-12 text-center text-[#556B82] dark:text-[#8A9DB2] text-sm">
            Loading {bankName} mortgage registers...
          </div>
        ) : displayedMortgages.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <div className="w-12 h-12 mx-auto rounded-lg bg-[#EBF5FF] dark:bg-[#0070F2]/15 border border-[#B3D7FF] dark:border-[#0070F2]/30 flex items-center justify-center text-[#0070F2] dark:text-[#4DB1FF] font-bold text-lg">
              📄
            </div>
            <h3 className="text-base font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">No Mortgage Files Found</h3>
            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] max-w-md mx-auto">
              There are currently no mortgage or security files recorded under {bankName} matching your search filter.
            </p>
            <div className="no-print flex items-center justify-center gap-2.5 mt-2">
              {canImportMortgages && (
                <button
                  type="button"
                  onClick={() => excelFileInputRef.current?.click()}
                  className="px-4 py-2 bg-[#188918] hover:bg-[#147214] text-white rounded-md text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Import Excel</span>
                </button>
              )}
              <button
                type="button"
                disabled={!canAddInActiveBranchView}
                title={addDisabledTooltip}
                onClick={() => setIsModalOpen(true)}
                className="px-4 py-2 bg-[#0070F2] hover:bg-[#0057D2] text-white rounded-md text-xs font-semibold disabled:opacity-45 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
              >
                {canAddInActiveBranchView ? '+ Add Mortgage File' : 'Add Mortgage (View-Only)'}
              </button>
            </div>
          </div>
        ) : (
          <>
            {viewMode === 'cards' && (
              <div className="no-print p-4 grid grid-cols-1 lg:grid-cols-2 gap-4 bg-slate-50/40 dark:bg-slate-950/40">
            {displayedMortgages.map((m, idx) => {
              const rowNumber = (page - 1) * pageSize + idx + 1;
              const canModify = canUserModifyMortgage(effectiveUser, m);
              return (
              <div
                key={m.id || idx}
                onClick={() => setSelectedRecordForView(m)}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs hover:border-blue-300 dark:hover:border-blue-700 hover:shadow-md transition-all p-5 space-y-3.5 cursor-pointer"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="font-mono tabular-nums text-slate-400">#{rowNumber}</span>
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-medium border border-emerald-200/80 dark:border-emerald-800/80 tabular-nums">
                        {m.month_sheet || m.source_sheet || '-'}
                        {m.record_year ? ` ${m.record_year}` : ''}
                      </span>
                      <span
                        className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium border border-slate-200/80 dark:border-slate-700"
                        title="Bank Branch Station"
                      >
                        {m.bank_branch_station || m.bank_branch || m.client_branch_location || m.branch || 'No Bank Branch'}
                      </span>
                      {(m.firm_branch_station || m.branch_name) && (
                        <span
                          className="px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-medium border border-indigo-200/80 dark:border-indigo-800/80"
                          title="MK Firm Branch (MK Office)"
                        >
                          MK: {m.firm_branch_station || m.branch_name}
                        </span>
                      )}
                      {!canModify && (
                        <StatusBadge
                          tone="amber"
                          size="xs"
                          showDot={false}
                          icon={<Lock className="w-2.5 h-2.5" />}
                          label="View Only"
                        />
                      )}
                      {m.rim_no && (
                        <span className="font-mono tabular-nums font-semibold text-blue-600">
                          RIM: {m.rim_no}
                        </span>
                      )}
                    </div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-1.5 truncate">
                      {m.client_name || m.mortgagor_name || m.borrower_name || m.name || 'N/A'}
                    </h3>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end" onClick={(e) => e.stopPropagation()}>
                    {confirmDeleteId === String(m.id) && canModify ? (
                      <div className="inline-flex items-center gap-1 bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 px-2 py-1 rounded-full">
                        <button
                          type="button"
                          disabled={deletingId === String(m.id)}
                          onClick={() => handleDeleteRecord(m)}
                          className="px-2 py-0.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-semibold disabled:opacity-50"
                        >
                          {deletingId === String(m.id) ? '...' : 'Confirm Delete'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-0.5 rounded-full bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-[10px] font-medium"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <RowActionMenu
                        ariaLabel={`Actions for ${m.client_name || 'mortgage record'}`}
                        items={[
                          {
                            id: 'view',
                            label: 'Inspect Full Record',
                            icon: <Eye className="w-3.5 h-3.5" />,
                            onClick: () => setSelectedRecordForView(m),
                          },
                          {
                            id: 'edit',
                            label: canModify ? 'Edit / Transfer File' : 'Edit (View Only)',
                            icon: <Edit3 className="w-3.5 h-3.5" />,
                            disabled: !canModify,
                            disabledReason: `View-Only: Editing disabled outside ${effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch'}`,
                            onClick: () => handleEditRequest(m),
                          },
                          {
                            id: 'delete',
                            label: canModify ? 'Delete File' : 'Delete (View Only)',
                            icon: <Trash2 className="w-3.5 h-3.5" />,
                            danger: true,
                            dividerBefore: true,
                            disabled: !canModify,
                            disabledReason: `View-Only: Deleting disabled outside ${effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch'}`,
                            onClick: () => setConfirmDeleteId(String(m.id)),
                          },
                        ]}
                      />
                    )}
                  </div>
                </div>

                {/* Prominent Property Description */}
                <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 rounded-xl p-3">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                    Property Description
                  </span>
                  <p className="text-xs text-slate-800 dark:text-slate-200 font-medium mt-0.5 whitespace-normal leading-relaxed">
                    {m.property_description || m.description || m.title_deed_no || (
                      <span className="italic text-slate-400">Not recorded in source data</span>
                    )}
                  </p>
                </div>

                {/* Financial Breakdown Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div className="bg-white dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 rounded-xl p-2.5">
                    <span className="text-slate-400 block">Loan Amount</span>
                    <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">{formatUGX(m.loan_amount)}</span>
                  </div>
                  <div className="bg-white dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 rounded-xl p-2.5">
                    <span className="text-slate-400 block">Stamp Duty</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">{formatUGX(m.stamp_duty)}</span>
                  </div>
                  <div className="bg-white dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 rounded-xl p-2.5">
                    <span className="text-slate-400 block">Extra Copies</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">{formatUGX(m.extra_copies)}</span>
                  </div>
                  <div className="bg-white dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 rounded-xl p-2.5">
                    <span className="text-slate-400 block">Registration</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">{formatUGX(m.registration_fee ?? m.registration)}</span>
                  </div>
                  <div className="bg-white dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 rounded-xl p-2.5">
                    <span className="text-slate-400 block">Other Fees</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">{formatUGX(m.other_fees ?? m.other_disbursements ?? m.other)}</span>
                  </div>
                  <div className="bg-white dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 rounded-xl p-2.5">
                    <span className="text-slate-400 block">Bank Charges</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">{formatUGX(m.bank_charges)}</span>
                  </div>
                  <div className="bg-white dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 rounded-xl p-2.5">
                    <span className="text-slate-400 block">Transport</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">{formatUGX(m.transport)}</span>
                  </div>
                  <div className="bg-white dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 rounded-xl p-2.5">
                    <span className="text-slate-400 block">Linkage Fees</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">{formatUGX(m.linkage_fees)}</span>
                  </div>
                </div>

                {/* Totals Row */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] bg-blue-50/50 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/60 rounded-xl p-3">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Total Disb.</span>
                    <span className="font-mono tabular-nums font-bold text-amber-700 dark:text-amber-400">{formatUGX(m.total_disbursements)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Legal Fees</span>
                    <span className="font-mono tabular-nums font-bold text-indigo-700 dark:text-indigo-400">{formatUGX(m.legal_fees)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">VAT 18%</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">{formatUGX(m.vat_18 ?? m.vat)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Grand Total</span>
                    <span className="font-mono tabular-nums font-bold text-blue-700 dark:text-blue-400">{formatUGX(m.grand_total)}</span>
                  </div>
                </div>

                {/* Dates, Status & Comments */}
                <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                  <div className="flex flex-wrap items-center gap-3">
                    <span>Receipt: <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">{formatDate(m.date_of_receipt)}</strong></span>
                    <span>Payment: <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">{formatDate(m.date_of_payment)}</strong></span>
                    <span>Return: <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">{formatDate(m.date_of_return)}</strong></span>
                  </div>
                  <StatusBadge size="xs" status={m.status || 'Active'} />
                </div>
                {m.comments && (
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 bg-amber-50/50 dark:bg-amber-950/30 border border-amber-100 dark:border-amber-900/50 rounded-xl px-3 py-2">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Comments:</span> {m.comments}
                  </p>
                )}
              </div>
              );
            })}
              </div>
            )}

            <div
              ref={tableScrollRef}
              className={`mortgage-print-table-wrap w-full max-w-full overflow-x-auto overscroll-x-contain scroll-smooth ${
                viewMode === 'cards' ? 'hidden print:block' : ''
              }`}
            >
              <table className="mortgage-print-table table-fixed w-full min-w-[1280px] text-left border-collapse">
              <thead className="bg-slate-50/90 dark:bg-slate-800/60 print:bg-slate-50 border-b border-slate-200/80 dark:border-slate-800">
                <tr className="divide-x divide-slate-200/60 dark:divide-slate-800 print:divide-x-0">
                  <th className="w-12 py-3.5 px-3 text-center text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider whitespace-nowrap">
                    No.
                  </th>
                  <th className="w-[110px] py-3.5 px-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate whitespace-nowrap">
                    Date of Receipt
                  </th>
                  <th className="w-[140px] py-3.5 px-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate whitespace-nowrap">
                    Bank Branch
                  </th>
                  <th className="w-[180px] py-3.5 px-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate whitespace-nowrap">
                    Client Name
                  </th>
                  <th className="w-[120px] py-3.5 px-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate whitespace-nowrap">
                    RIM No
                  </th>
                  <th className="w-[240px] py-3.5 px-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate whitespace-nowrap">
                    Description
                  </th>
                  <th className="print-col-num w-[130px] py-3.5 px-3.5 text-right text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate whitespace-nowrap">
                    Loan Amount
                  </th>
                  <th className="print-col-num w-[140px] py-3.5 px-3.5 text-right text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate whitespace-nowrap">
                    <span className="print:hidden">Total Disb.</span>
                    <span className="hidden print:inline">Total Disbursements</span>
                  </th>
                  <th className="print-col-num w-[140px] py-3.5 px-3.5 text-right text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate whitespace-nowrap">
                    Grand Total
                  </th>
                  <th className="print:hidden w-[64px] py-3.5 px-3 text-right text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider whitespace-nowrap">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900 print:bg-white text-slate-800 dark:text-slate-200 print:text-slate-800">
                {displayedMortgages.map((m, idx) => {
                  const rowNo = (page - 1) * pageSize + idx + 1;
                  const receiptText = formatDate(m.date_of_receipt);
                  const branchText =
                    m.bank_branch_station ||
                    m.bank_branch ||
                    m.client_branch_location ||
                    m.branch ||
                    '-';
                  const firmOfficeText = m.firm_branch_station || m.branch_name || '';
                  const clientText =
                    m.client_name || m.mortgagor_name || m.borrower_name || m.name || 'N/A';
                  const rimText = m.rim_no || m.file_number || '-';
                  const descText = m.property_description || m.description || m.title_deed_no || '';
                  const loanText = formatAmount(m.loan_amount);
                  const disbText = formatAmount(m.total_disbursements);
                  const grandText = formatAmount(m.grand_total);
                  const canModifyRow = canUserModifyMortgage(effectiveUser, m);

                  return (
                    <tr
                      key={m.id || rowNo}
                      onClick={() => setSelectedRecordForView(m)}
                      className="hover:bg-slate-50/90 dark:hover:bg-slate-800/50 transition-colors cursor-pointer divide-x divide-slate-100/70 dark:divide-slate-800 print:divide-x-0"
                    >
                      <td className="w-12 py-3.5 px-3 text-center text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500 print:text-slate-500 whitespace-nowrap">
                        {rowNo}
                      </td>
                      <td
                        className="print-col-text py-3.5 px-3.5 text-left text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 print:text-slate-600 truncate whitespace-nowrap"
                        title={receiptText}
                      >
                        {receiptText}
                      </td>
                      <td
                        className="print-col-text py-3.5 px-3.5 text-left text-xs font-medium text-slate-700 dark:text-slate-300 print:text-slate-700 truncate whitespace-nowrap"
                        title={
                          `${branchText}${firmOfficeText ? ` · MK Office: ${firmOfficeText}` : ''}${
                            canModifyRow ? '' : ' (View-only)'
                          }`
                        }
                      >
                        <div className="flex items-center gap-1 min-w-0">
                          <span className="truncate">{branchText}</span>
                          {!canModifyRow && (
                            <span
                              className="print:hidden text-amber-600 dark:text-amber-400 inline-flex shrink-0"
                              title="View-only (external branch)"
                            >
                              <Lock className="w-3 h-3" />
                            </span>
                          )}
                        </div>
                        {firmOfficeText && (
                          <div className="print:hidden text-[10px] font-normal text-slate-400 dark:text-slate-500 truncate mt-0.5">
                            MK: {firmOfficeText}
                          </div>
                        )}
                      </td>
                      <td
                        className="print-col-text py-3.5 px-3.5 text-left text-xs font-semibold text-slate-900 dark:text-slate-100 print:text-slate-900 truncate whitespace-nowrap"
                        title={clientText}
                      >
                        {clientText}
                      </td>
                      <td
                        className="print-col-text py-3.5 px-3.5 text-left text-xs font-mono tabular-nums font-medium text-blue-600 dark:text-blue-400 print:text-blue-600 truncate whitespace-nowrap"
                        title={rimText}
                      >
                        {rimText}
                      </td>
                      <td
                        className="print-col-text py-3.5 px-3.5 text-left text-xs text-slate-700 dark:text-slate-300 print:text-slate-700 truncate whitespace-nowrap"
                        title={descText || 'No description'}
                      >
                        {descText || <span className="text-slate-400 italic">-</span>}
                      </td>
                      <td
                        className="print-col-num py-3.5 px-3.5 text-right text-xs font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 print:text-slate-900 truncate whitespace-nowrap"
                        title={formatUGX(m.loan_amount, false)}
                      >
                        {loanText}
                      </td>
                      <td
                        className="print-col-num py-3.5 px-3.5 text-right text-xs font-mono tabular-nums font-semibold text-amber-700 dark:text-amber-400 print:text-amber-700 truncate whitespace-nowrap"
                        title={formatUGX(m.total_disbursements, false)}
                      >
                        {disbText}
                      </td>
                      <td
                        className="print-col-num py-3.5 px-3.5 text-right text-xs font-mono tabular-nums font-bold text-blue-700 dark:text-blue-400 print:text-blue-700 truncate whitespace-nowrap"
                        title={formatUGX(m.grand_total, false)}
                      >
                        {grandText}
                      </td>
                      <td
                        className="print:hidden py-3.5 px-3 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <RowActionMenu
                          ariaLabel={`Actions for ${clientText}`}
                          items={[
                            {
                              id: 'view',
                              label: 'Inspect Full Record',
                              icon: <Eye className="w-3.5 h-3.5" />,
                              onClick: () => setSelectedRecordForView(m),
                            },
                            {
                              id: 'edit',
                              label: canModifyRow ? 'Edit / Transfer File' : 'Edit (View Only)',
                              icon: <Edit3 className="w-3.5 h-3.5" />,
                              disabled: !canModifyRow,
                              disabledReason: `View-Only: Editing disabled outside ${effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch'}`,
                              onClick: () => handleEditRequest(m),
                            },
                            {
                              id: 'delete',
                              label: canModifyRow ? 'Delete Record' : 'Delete (View Only)',
                              icon: <Trash2 className="w-3.5 h-3.5" />,
                              danger: true,
                              dividerBefore: true,
                              disabled: !canModifyRow,
                              disabledReason: `View-Only: Deleting disabled outside ${effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch'}`,
                              onClick: () => {
                                setConfirmDeleteId(String(m.id));
                                setSelectedRecordForView(m);
                              },
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
                <tr
                  className="hidden print:table-row mortgage-print-totals-row bg-slate-50 border-t-2 border-[#1e3a8a] font-bold text-slate-900"
                  style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}
                >
                  <td colSpan={6} className="print-col-text py-2.5 px-3.5 text-left text-xs uppercase tracking-wider">
                    TOTAL RECORDS: {activeTotalCount} · TOTAL UGX
                  </td>
                  <td className="print-col-num py-2.5 px-3.5 text-right text-xs font-mono tabular-nums">
                    {filteredTotals.loan.toLocaleString()}
                  </td>
                  <td className="print-col-num py-2.5 px-3.5 text-right text-xs font-mono tabular-nums text-amber-800">
                    {filteredTotals.disbursements.toLocaleString()}
                  </td>
                  <td className="print-col-num py-2.5 px-3.5 text-right text-xs font-mono tabular-nums text-blue-800">
                    {filteredTotals.grandTotal.toLocaleString()}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          {/* Pagination Bar */}
          <div className="no-print px-4 sm:px-5 py-3 border-t border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-400">
              <span className="font-mono tabular-nums">
                Showing <strong className="text-slate-900 dark:text-slate-100">{activeStartIndex}–{activeEndIndex}</strong> of{' '}
                <strong className="text-slate-900 dark:text-slate-100">{activeTotalCount.toLocaleString()}</strong> records
              </span>

              <label className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                <span>Rows:</span>
                <select
                  aria-label="Rows per page"
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono tabular-nums text-slate-800 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || loading}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold disabled:opacity-45 disabled:cursor-not-allowed transition whitespace-nowrap shrink-0"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Previous</span>
              </button>

              <span className="px-2 text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                Page <strong>{page}</strong> of <strong>{activeTotalPages}</strong>
              </span>

              <button
                type="button"
                onClick={() => setPage((p) => Math.min(activeTotalPages, p + 1))}
                disabled={page >= activeTotalPages || loading}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold disabled:opacity-45 disabled:cursor-not-allowed transition whitespace-nowrap shrink-0"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          {/* Formal Print-Only Report Footer */}
          <div className="hidden print:block print-only mt-3 pt-2 border-t border-slate-300 text-[8.5pt] text-slate-600">
            <div className="flex items-center justify-between">
              <span>
                MUHUMUZA-KIIZA ADVOCATES &amp; LEGAL CONSULTANTS · {bankName} ({reportPeriodTitle})
              </span>
              <span>
                Date Printed: <strong className="text-slate-900">{printedTimestamp}</strong>
              </span>
            </div>
          </div>
          </>
        )}
      </div>
      </>
      )}

      {/* Full Record Detail View Modal (All Fields) */}
      {selectedRecordForView && (
        <div className="no-print fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
            <div className="bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 px-6 py-4 text-white flex items-center justify-between shrink-0">
              <div>
                <div className="flex items-center gap-2 text-xs text-blue-300">
                  <span className="px-2 py-0.5 rounded bg-blue-500/20 border border-blue-400/30 font-semibold">
                    {selectedRecordForView.client_bank_name || selectedRecordForView.bank_name || bankName}
                  </span>
                  <span>·</span>
                  <span>
                    {selectedRecordForView.month_sheet || selectedRecordForView.source_sheet || 'Register'}{' '}
                    {selectedRecordForView.record_year || ''}
                  </span>
                  <span>·</span>
                  <span className="font-mono">RIM: {selectedRecordForView.rim_no || '-'}</span>
                </div>
                <h2 className="text-lg font-bold text-white mt-1">
                  {selectedRecordForView.client_name || selectedRecordForView.mortgagor_name || 'Mortgage File Details'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRecordForView(null)}
                className="text-slate-300 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5 text-xs">
              {isHydratingRecord && (
                <div className="px-3.5 py-2 rounded-lg bg-blue-50 dark:bg-blue-950/50 border border-blue-200/80 dark:border-blue-900 text-blue-700 dark:text-blue-300 text-xs font-medium">
                  Loading full 19-column financial breakdown &amp; security particulars...
                </div>
              )}
              {/* Section 1: Core Particulars */}
              <div className="bg-slate-50 dark:bg-slate-800/50 p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                <h3 className="font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider text-[11px]">
                  1. File Particulars &amp; Security Description
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Bank Name</span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {selectedRecordForView.client_bank_name || selectedRecordForView.bank_name || bankName}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Bank Branch Station</span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {selectedRecordForView.bank_branch_station ||
                        selectedRecordForView.bank_branch ||
                        selectedRecordForView.client_branch_location ||
                        selectedRecordForView.branch ||
                        '-'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">MK Firm Branch (MK Office)</span>
                    <span className="font-semibold text-indigo-700 dark:text-indigo-300">
                      {selectedRecordForView.firm_branch_station ||
                        selectedRecordForView.branch_name ||
                        '-'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Record Year &amp; Month</span>
                    <span className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {selectedRecordForView.month_sheet || '-'} {selectedRecordForView.record_year || ''}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Status</span>
                    <div className="mt-1">
                      <StatusBadge size="xs" status={selectedRecordForView.status || 'Active'} />
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Client / Mortgagor Name</span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {selectedRecordForView.client_name || selectedRecordForView.mortgagor_name || '-'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">RIM NO.</span>
                    <span className="font-mono tabular-nums font-semibold text-blue-700 dark:text-blue-400">
                      {selectedRecordForView.rim_no || '-'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Loan Amount</span>
                    <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                      {formatUGX(selectedRecordForView.loan_amount, false)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Source Sheet</span>
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      {selectedRecordForView.source_sheet || '-'}
                    </span>
                  </div>
                  <div className="col-span-2 sm:col-span-4">
                    <span className="text-slate-500 dark:text-slate-400 block">Property Description</span>
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {selectedRecordForView.property_description || selectedRecordForView.description || '-'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Dedicated Bank-Specific Particulars when viewing I&M Bank, Bank of Baroda, or KCB */}
              {isDedicatedBank && (() => {
                const bsd = selectedRecordForView.bank_specific_data || {};
                if (isIMBank(bankName)) {
                  return (
                    <div className="bg-sky-50/70 dark:bg-sky-950/30 p-4 rounded-xl border border-sky-200/80 dark:border-sky-900/50 space-y-2.5">
                      <h3 className="font-bold text-sky-900 dark:text-sky-200 uppercase tracking-wider text-[11px]">
                        I&amp;M Bank Security &amp; Valuation Particulars
                      </h3>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Customer CIF</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{selectedRecordForView.customer_cif || bsd.customer_cif || '-'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Facility Reference</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{selectedRecordForView.facility_reference || bsd.facility_reference || '-'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Relationship Manager</span>
                          <span className="font-medium text-slate-900 dark:text-slate-100">{selectedRecordForView.relationship_manager || bsd.relationship_manager || '-'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Security Type</span>
                          <span className="font-medium text-slate-900 dark:text-slate-100">{selectedRecordForView.security_type || bsd.security_type || '-'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Title Tenure</span>
                          <span className="font-medium text-slate-900 dark:text-slate-100">{selectedRecordForView.title_type || bsd.title_type || '-'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Forced Sale Value (FSV)</span>
                          <span className="font-mono tabular-nums font-bold text-sky-700 dark:text-sky-400">{formatUGX(selectedRecordForView.forced_sale_value ?? bsd.forced_sale_value, false)}</span>
                        </div>
                      </div>
                    </div>
                  );
                }
                if (isBarodaBank(bankName)) {
                  return (
                    <div className="bg-orange-50/70 dark:bg-orange-950/30 p-4 rounded-xl border border-orange-200/80 dark:border-orange-900/50 space-y-2.5">
                      <h3 className="font-bold text-orange-900 dark:text-orange-200 uppercase tracking-wider text-[11px]">
                        Bank of Baroda Sanction &amp; URA Compliance
                      </h3>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Baroda Account No.</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{selectedRecordForView.baroda_account_no || bsd.baroda_account_no || '-'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Scheme / SOL Code</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{selectedRecordForView.scheme_code || bsd.scheme_code || '-'} / {selectedRecordForView.baroda_branch_code || bsd.baroda_branch_code || '-'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Sanction Letter Ref</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{selectedRecordForView.sanction_letter_ref || bsd.sanction_letter_ref || '-'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Security Nature</span>
                          <span className="font-medium text-slate-900 dark:text-slate-100">{selectedRecordForView.security_nature || bsd.security_nature || '-'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Title Custody Status</span>
                          <span className="font-medium text-slate-900 dark:text-slate-100">{selectedRecordForView.title_custody_status || bsd.title_custody_status || '-'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">URA Stamp Duty PRN</span>
                          <span className="font-mono tabular-nums font-bold text-orange-700 dark:text-orange-400">{selectedRecordForView.ura_prn || bsd.ura_prn || '-'}</span>
                        </div>
                      </div>
                    </div>
                  );
                }
                return (
                  <div className="bg-emerald-50/70 dark:bg-emerald-950/30 p-4 rounded-xl border border-emerald-200/80 dark:border-emerald-900/50 space-y-2.5">
                    <h3 className="font-bold text-emerald-900 dark:text-emerald-200 uppercase tracking-wider text-[11px]">
                      KCB Panel Instruction &amp; Perfection Tracking
                    </h3>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">KCB Customer ID</span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{selectedRecordForView.kcb_customer_id || bsd.kcb_customer_id || '-'}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">Panel Instruction No.</span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{selectedRecordForView.panel_instruction_no || bsd.panel_instruction_no || '-'}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">Facility Type</span>
                        <span className="font-medium text-slate-900 dark:text-slate-100">{selectedRecordForView.facility_type || bsd.facility_type || '-'}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">Perfection Stage</span>
                        <span className="font-medium text-slate-900 dark:text-slate-100">{selectedRecordForView.perfection_stage || bsd.perfection_stage || '-'}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">Instrument Number</span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{selectedRecordForView.instrument_number || bsd.instrument_number || '-'}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">SLA Target Date</span>
                        <span className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400">{formatDate(selectedRecordForView.sla_target_date || bsd.sla_target_date)}</span>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Section 2: Disbursements & Legal Fees */}
              <div className="bg-slate-50 dark:bg-slate-800/50 p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                <h3 className="font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider text-[11px]">
                  2. Statutory Disbursements, Legal Fees &amp; Grand Total
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Stamp Duty</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{formatUGX(selectedRecordForView.stamp_duty, false)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Extra Copies</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{formatUGX(selectedRecordForView.extra_copies, false)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Registration Fee</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{formatUGX(selectedRecordForView.registration_fee ?? selectedRecordForView.registration, false)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Other Fees</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{formatUGX(selectedRecordForView.other_fees ?? selectedRecordForView.other_disbursements ?? selectedRecordForView.other, false)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Bank Charges</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{formatUGX(selectedRecordForView.bank_charges, false)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Transport</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{formatUGX(selectedRecordForView.transport, false)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Linkage Fees</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{formatUGX(selectedRecordForView.linkage_fees, false)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Total Disbursements</span>
                    <span className="font-mono tabular-nums font-bold text-amber-700 dark:text-amber-400">{formatUGX(selectedRecordForView.total_disbursements, false)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Legal Fees</span>
                    <span className="font-mono tabular-nums font-bold text-indigo-700 dark:text-indigo-400">{formatUGX(selectedRecordForView.legal_fees, false)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">VAT (18%)</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{formatUGX(selectedRecordForView.vat_18 ?? selectedRecordForView.vat, false)}</span>
                  </div>
                  <div className="col-span-2 bg-blue-900 text-white p-2.5 rounded-lg flex items-center justify-between">
                    <span className="font-semibold text-blue-200">Grand Total</span>
                    <span className="font-mono tabular-nums font-bold text-sm">{formatUGX(selectedRecordForView.grand_total, false)}</span>
                  </div>
                </div>
              </div>

              {/* Section 3: Dates & Comments */}
              <div className="bg-slate-50 dark:bg-slate-800/50 p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                <h3 className="font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider text-[11px]">
                  3. Dates, Assignment &amp; Comments
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Date of Receipt</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{formatDate(selectedRecordForView.date_of_receipt)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Date of Payment</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{formatDate(selectedRecordForView.date_of_payment)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Date of Return</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{formatDate(selectedRecordForView.date_of_return)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Department</span>
                    <span className="font-medium text-slate-800 dark:text-slate-200">{selectedRecordForView.department || 'Banking & Securities'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Assigned Advocate</span>
                    <span className="font-medium text-slate-800 dark:text-slate-200">{selectedRecordForView.assigned_lawyer_name || '-'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Created At</span>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">{formatDate(selectedRecordForView.created_at)}</span>
                  </div>
                  <div className="col-span-2 sm:col-span-3">
                    <span className="text-slate-500 dark:text-slate-400 block">Comments / Remarks</span>
                    <span className="font-medium text-slate-900 dark:text-slate-100">{selectedRecordForView.comments || '-'}</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
              {(() => {
                const canModifySelected = canUserModifyMortgage(effectiveUser, selectedRecordForView);
                const isConfirming = confirmDeleteId === String(selectedRecordForView.id);
                return (
                  <>
                    <div className="flex items-center gap-2">
                      {isConfirming && canModifySelected ? (
                        <div className="flex items-center gap-2 bg-rose-50 border border-rose-200 px-3 py-1.5 rounded-lg">
                          <span className="text-xs font-semibold text-rose-800">Delete permanently?</span>
                          <button
                            type="button"
                            disabled={deletingId === String(selectedRecordForView.id)}
                            onClick={() => handleDeleteRecord(selectedRecordForView)}
                            className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition disabled:opacity-50"
                          >
                            {deletingId === String(selectedRecordForView.id) ? 'Deleting...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2.5 py-1 rounded border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-medium transition"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={!canModifySelected}
                          title={
                            canModifySelected
                              ? 'Delete mortgage record'
                              : `View-Only: You can only delete mortgages belonging to your assigned branch (${effectiveUser?.branchName || currentUser?.branchName || 'your station'}).`
                          }
                          onClick={() => {
                            if (!canModifySelected) return;
                            setConfirmDeleteId(String(selectedRecordForView.id));
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border transition border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          {canModifySelected ? <Trash2 className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                          <span>Delete</span>
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          setSelectedRecordForView(null);
                        }}
                        className="px-4 py-2 border border-slate-300 text-slate-700 hover:bg-slate-100 rounded-lg text-xs font-medium transition"
                      >
                        Close
                      </button>
                      <button
                        type="button"
                        disabled={!canModifySelected}
                        title={
                          canModifySelected
                            ? 'Edit or transfer mortgage file'
                            : `View-Only: Editing disabled outside ${effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch'}`
                        }
                        onClick={() => {
                          if (!canModifySelected) return;
                          const rec = selectedRecordForView;
                          setConfirmDeleteId(null);
                          setSelectedRecordForView(null);
                          handleEditRequest(rec);
                        }}
                        className="inline-flex items-center gap-1.5 px-5 py-2 rounded-md text-xs font-semibold transition bg-[#0070F2] hover:bg-[#0057D2] text-white disabled:bg-slate-200 disabled:text-slate-500 disabled:opacity-70 disabled:cursor-not-allowed cursor-pointer"
                      >
                        {!canModifySelected && <Lock className="w-3.5 h-3.5" />}
                        <span>{canModifySelected ? 'Edit / Transfer File' : 'View-Only (External Branch)'}</span>
                      </button>
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Conditionally rendered AddMortgageModal */}
      {isModalOpen && (
        <div className="no-print">
          <AddMortgageModal 
            bankName={bankName}
            defaultMonth={filters.month || undefined}
            currentUser={currentUser} 
            onClose={() => setIsModalOpen(false)} 
            onSuccess={(savedRecord, meta) => {
              if (savedRecord) {
                setMortgages((prev) => {
                  const exists = prev.some((item) => item.id && item.id === savedRecord.id);
                  return exists ? prev : [savedRecord, ...prev];
                });
                if (
                  filters.month &&
                  savedRecord.month_sheet &&
                  savedRecord.month_sheet.toLowerCase() !== filters.month.toLowerCase()
                ) {
                  setFilters((prev) => ({ ...prev, month: savedRecord.month_sheet }));
                }
              }
              if (meta && meta.cloudSaved === false && meta.cloudError) {
                setCloudRlsNotice(meta.cloudError);
              } else if (meta?.cloudSaved) {
                setCloudRlsNotice(null);
              }
              loadBankData(1, pageSize, true);
            }} 
          />
        </div>
      )}

      {/* Conditionally rendered EditMortgageModal */}
      {selectedRecordForEdit && (
        <div className="no-print">
          <EditMortgageModal 
            record={selectedRecordForEdit} 
            currentUser={currentUser} 
            onClose={() => setSelectedRecordForEdit(null)} 
            onSuccess={(updatedRecord, meta) => {
              if (updatedRecord) {
                setMortgages((prev) =>
                  prev.map((item) =>
                    String(item.id) === String(updatedRecord.id)
                      ? { ...item, ...updatedRecord }
                      : item
                  )
                );
              }
              if (meta && meta.cloudSaved === false && meta.cloudError) {
                setCloudRlsNotice(meta.cloudError);
              } else if (meta?.cloudSaved) {
                setCloudRlsNotice(null);
              }
              loadBankData(page, pageSize, true);
            }} 
          />
        </div>
      )}

      {/* Conditionally rendered ImportMortgagesModal (Super Admin or explicit can_import_mortgages only) */}
      {canImportMortgages && isImportModalOpen && (
        <div className="no-print">
          <ImportMortgagesModal
            defaultBank={bankName}
            defaultMonth={filters.month || MONTHS[new Date().getMonth()]}
            defaultYear={new Date().getFullYear()}
            initialFile={selectedImportFile}
            currentUser={effectiveUser}
            userPermissions={userPermissions}
            onClose={() => {
              setIsImportModalOpen(false);
              setSelectedImportFile(null);
            }}
            onSuccess={(meta) => {
              if (meta && meta.cloudSaved === false && meta.cloudError) {
                setCloudRlsNotice(meta.cloudError);
              } else if (meta?.cloudSaved) {
                setCloudRlsNotice(null);
              }
              loadBankData(1, pageSize, true);
            }}
          />
        </div>
      )}
    </div>
  );
};

export default BankWorkspace;
