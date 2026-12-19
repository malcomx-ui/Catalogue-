import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import * as XLSX from 'xlsx';
import {
  FileSpreadsheet,
  Download,
  Printer,
  FileText,
  AlertTriangle,
  X,
  Edit3,
  Trash2,
  Loader2,
  Database,
  Search,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  RefreshCw,
  FileCheck2,
} from 'lucide-react';
import {
  OpbMortgageService,
  OpbMortgageRecord,
  OPB_MORTGAGES_COLLECTION,
  OPB_LOCAL_STORAGE_KEY,
  PRN_PAYMENT_STATUS_OPTIONS,
  extractRecordPrnStatus,
  invalidateOpbMortgageCache,
  pruneRecordFromOpbSwrCache,
  removeLocalOpbMortgageCacheById,
  splitOpbPrns,
  normalizeOpbPaymentStatus,
} from '../../../services/opbMortgageService';
import { pb } from '../../../lib/pocketbase';
import {
  CANONICAL_MONTHS,
  extractAvailableMortgageYears,
  extractDistinctBankBranches,
  extractDistinctMkOffices,
  formatActivePeriodSummary,
  getRecordDerivedPeriod,
  matchesBankBranchFilter,
  matchesMkOfficeFilter,
  matchesMortgagePeriodFilters,
  matchesPaymentStatusPrnFilter,
  mergeDistinctBankBranches,
} from '../../../utils/mortgagePeriod';
import {
  getEffectiveUser,
  isStrictSuperAdmin,
  canModifyFtbOrOpbMortgages,
  isBranchScopedMortgageViewer,
  resolveBranchMeta,
} from '../../../lib/supabase';
import {
  canViewTotalPortfolioValue,
  canMarkMortgageSettled,
  canReopenSettledMortgage,
} from '../../../utils/permissions';
import { useApp } from '../../../context/AppContext';
import { showCleanMessage } from '../../../utils/notification';
import { DEFAULT_FIRM_BRANCHES } from '../banks/bankConfigs';
import { OpbMortgageFormModal } from './OpbMortgageFormModal';
import { OpbImportExcelModal } from './OpbImportExcelModal';
import {
  computeDueBalance,
  extractRecordPaymentHistory,
  formatDueBalance,
} from '../../../utils/mortgagePayment';
import { PaymentHistoryDetailsSection } from '../shared/PartialPaymentTracker';
import {
  MortgageLifecycleFilter,
  extractMortgageLifecycleState,
  matchesMortgageLifecycleFilter,
  normalizeMortgageLifecycleStatus,
} from '../../../utils/mortgageLifecycle';
import {
  MortgageLifecycleDetailsCard,
  MortgageSettlementModal,
} from '../shared/MortgageSettlementModal';

export interface OpbWorkspaceProps {
  currentUser?: any;
  onBack: () => void;
  externalAction?: 'workspace' | 'add' | 'import';
  externalActionNonce?: number;
}

const formatUgx = (val?: number | null): string => {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n === 0) return '-';
  return `UGX ${n.toLocaleString()}`;
};

const formatTableAmount = (val?: number | null): string => {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n === 0) return '-';
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
};

const formatTableDueBalance = (val?: number | null): string => {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n <= 0) return 'Nil';
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
};

const formatDateShort = (raw?: string | null): string => {
  const clean = String(raw || '').trim();
  if (!clean) return '-';
  return /^\d{4}-\d{2}-\d{2}/.test(clean) ? clean.slice(0, 10) : clean;
};

const escapeCsvCell = (val: string | number | null | undefined): string => {
  const raw = String(val ?? '');
  if (raw.includes(',') || raw.includes('"') || raw.includes('\n')) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
};

export const OpbWorkspace: React.FC<OpbWorkspaceProps> = ({
  currentUser,
  onBack,
  externalAction,
  externalActionNonce,
}) => {
  const { userPermissions, selectedBranchFilter, branches } = useApp();
  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const isStrictSuper = isStrictSuperAdmin(effectiveUser);
  const canMutate = canModifyFtbOrOpbMortgages(effectiveUser);
  const canMarkSettled = canMarkMortgageSettled(effectiveUser);
  const canReopenSettled = canReopenSettledMortgage(effectiveUser);
  const showActionsColumn = canMutate || canMarkSettled || canReopenSettled;
  const isBranchScopedViewer = isBranchScopedMortgageViewer(effectiveUser);
  const assignedBranchMeta = useMemo(
    () => resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName),
    [effectiveUser?.branchId, effectiveUser?.branchName]
  );
  const canViewPortfolioValue = canViewTotalPortfolioValue(effectiveUser);

  const activeBranchId = isBranchScopedViewer
    ? assignedBranchMeta.id
    : userPermissions?.canViewAllBranches
    ? selectedBranchFilter || 'all'
    : effectiveUser?.branchId || 'all';
  const activeBranchName = isBranchScopedViewer
    ? assignedBranchMeta.name
    : branches?.find((b) => b.id === activeBranchId)?.name || effectiveUser?.branchName;

  const [records, setRecords] = useState<OpbMortgageRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [exporting, setExporting] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [filterMkOffice, setFilterMkOffice] = useState<string>(() =>
    isBranchScopedViewer ? assignedBranchMeta.name : ''
  );
  const [filterBankBranch, setFilterBankBranch] = useState<string>('');
  const [filterMonth, setFilterMonth] = useState<string>('');
  const [filterYear, setFilterYear] = useState<string>('');
  const [filterPaymentStatusPrn, setFilterPaymentStatusPrn] = useState<string>('');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [availableYears, setAvailableYears] = useState<number[]>(() =>
    extractAvailableMortgageYears([])
  );
  const [availableMkOffices, setAvailableMkOffices] = useState<string[]>(() =>
    isBranchScopedViewer
      ? [assignedBranchMeta.name]
      : extractDistinctMkOffices([], [...(branches || []), ...DEFAULT_FIRM_BRANCHES])
  );
  const [availableBankBranches, setAvailableBankBranches] = useState<string[]>(() =>
    OpbMortgageService.getKnownBankBranches()
  );
  const [lifecycleTab, setLifecycleTab] = useState<MortgageLifecycleFilter>('active');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(25);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [activeCount, setActiveCount] = useState<number>(0);
  const [settledCount, setSettledCount] = useState<number>(0);
  const [totalPortfolioLoan, setTotalPortfolioLoan] = useState<number>(0);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [isAddOpen, setIsAddOpen] = useState<boolean>(false);
  const [editingRecord, setEditingRecord] = useState<OpbMortgageRecord | null>(null);
  const [selectedRecordForView, setSelectedRecordForView] = useState<OpbMortgageRecord | null>(null);
  const [settlementModalState, setSettlementModalState] = useState<{
    mode: 'settle' | 'reopen';
    record: OpbMortgageRecord;
  } | null>(null);
  const [isImportOpen, setIsImportOpen] = useState<boolean>(false);
  const [selectedImportFile, setSelectedImportFile] = useState<File | null>(null);
  const excelFileInputRef = useRef<HTMLInputElement | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [isReportOpen, setIsReportOpen] = useState<boolean>(false);
  const [reportLoading, setReportLoading] = useState<boolean>(false);
  const [reportRecords, setReportRecords] = useState<OpbMortgageRecord[]>([]);
  const [reportLifecycleScope, setReportLifecycleScope] = useState<MortgageLifecycleFilter>('all');

  useEffect(() => {
    if (isBranchScopedViewer) {
      setFilterMkOffice(assignedBranchMeta.name);
      setAvailableMkOffices([assignedBranchMeta.name]);
      return;
    }
    setAvailableMkOffices((prev) =>
      extractDistinctMkOffices([], [...(branches || []), ...DEFAULT_FIRM_BRANCHES], prev)
    );
  }, [branches, isBranchScopedViewer, assignedBranchMeta.name]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setPage(1);
  }, [
    debouncedSearch,
    filterMkOffice,
    filterBankBranch,
    filterMonth,
    filterYear,
    filterPaymentStatusPrn,
    dateFrom,
    dateTo,
    pageSize,
    activeBranchId,
    lifecycleTab,
  ]);

  const hasActiveFilters = useMemo(
    () =>
      Boolean(
        searchQuery.trim() ||
          debouncedSearch ||
          (!isBranchScopedViewer && filterMkOffice) ||
          filterBankBranch ||
          filterMonth ||
          filterYear ||
          filterPaymentStatusPrn ||
          dateFrom ||
          dateTo
      ),
    [
      searchQuery,
      debouncedSearch,
      isBranchScopedViewer,
      filterMkOffice,
      filterBankBranch,
      filterMonth,
      filterYear,
      filterPaymentStatusPrn,
      dateFrom,
      dateTo,
    ]
  );

  const resetFilters = useCallback(() => {
    setSearchQuery('');
    setDebouncedSearch('');
    setFilterMkOffice(isBranchScopedViewer ? assignedBranchMeta.name : '');
    setFilterBankBranch('');
    setFilterMonth('');
    setFilterYear('');
    setFilterPaymentStatusPrn('');
    setDateFrom('');
    setDateTo('');
    setPage(1);
  }, [isBranchScopedViewer, assignedBranchMeta.name]);

  const loadSeqRef = useRef<number>(0);
  const selectedViewRef = useRef<OpbMortgageRecord | null>(null);
  const editingRecordRef = useRef<OpbMortgageRecord | null>(null);

  useEffect(() => {
    selectedViewRef.current = selectedRecordForView;
  }, [selectedRecordForView]);

  useEffect(() => {
    editingRecordRef.current = editingRecord;
  }, [editingRecord]);

  const applyPageSnapshot = useCallback(
    (res: {
      data: OpbMortgageRecord[];
      count: number;
      totalLoan: number;
      activeCount?: number;
      settledCount?: number;
      availableYears?: number[];
      availableMkOffices?: string[];
      availableBankBranches?: string[];
    }) => {
      setRecords(res.data);
      setTotalCount(res.count);
      setTotalPortfolioLoan(res.totalLoan);
      if (typeof res.activeCount === 'number') {
        setActiveCount(res.activeCount);
      } else if (lifecycleTab === 'active') {
        setActiveCount(res.count);
      }
      if (typeof res.settledCount === 'number') {
        setSettledCount(res.settledCount);
      } else if (lifecycleTab === 'settled') {
        setSettledCount(res.count);
      }
      const totalAcrossAll =
        typeof res.activeCount === 'number' && typeof res.settledCount === 'number'
          ? res.activeCount + res.settledCount
          : res.count;
      if (totalAcrossAll === 0 && res.count === 0) {
        setSelectedRecordForView(null);
        setEditingRecord(null);
        setReportRecords([]);
      }
      if (page > 1 && res.data.length === 0 && res.count > 0) {
        setPage(Math.max(1, Math.ceil(res.count / pageSize)));
      }
      if (res.availableYears && res.availableYears.length > 0) {
        setAvailableYears(res.availableYears);
      } else if (totalAcrossAll === 0) {
        setAvailableYears(extractAvailableMortgageYears([]));
      }
      if (isBranchScopedViewer) {
        setAvailableMkOffices([assignedBranchMeta.name]);
      } else if (res.availableMkOffices && res.availableMkOffices.length > 0) {
        setAvailableMkOffices(
          extractDistinctMkOffices(
            [],
            [...(branches || []), ...DEFAULT_FIRM_BRANCHES],
            res.availableMkOffices
          )
        );
      }
      if (res.availableBankBranches && res.availableBankBranches.length > 0) {
        setAvailableBankBranches(res.availableBankBranches);
      } else if (!filterBankBranch && res.data.length > 0) {
        setAvailableBankBranches((prev) =>
          prev.length > 0 ? prev : extractDistinctBankBranches(res.data)
        );
      }
    },
    [
      page,
      pageSize,
      lifecycleTab,
      isBranchScopedViewer,
      assignedBranchMeta.name,
      branches,
      filterBankBranch,
    ]
  );

  const loadOpbRecords = useCallback(
    async (forceRefresh = false) => {
      const seq = ++loadSeqRef.current;
      const queryOpts = {
        page,
        pageSize,
        search: debouncedSearch,
        mkOffice: (isBranchScopedViewer ? assignedBranchMeta.name : filterMkOffice) || undefined,
        bankBranch: filterBankBranch || undefined,
        month: filterMonth || undefined,
        year: filterYear || undefined,
        paymentStatusPrn: filterPaymentStatusPrn || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        branchId: activeBranchId,
        branchName: activeBranchName,
        lifecycleStatus: lifecycleTab,
      };

      // Stale-While-Revalidate: paint immediately from short-lived cache on tab/page switches
      let hydratedFromCache = false;
      if (!forceRefresh) {
        const cachedSnap = OpbMortgageService.getCachedOpbPageSnapshot(effectiveUser, queryOpts);
        if (cachedSnap) {
          applyPageSnapshot(cachedSnap);
          hydratedFromCache = true;
          setLoading(false);
        }
      }
      if (!hydratedFromCache) {
        setLoading(true);
      }

      try {
        const res = await OpbMortgageService.fetchOpbMortgagesPage(effectiveUser, {
          ...queryOpts,
          forceRefresh,
        });
        if (seq !== loadSeqRef.current) return;
        applyPageSnapshot(res);
      } catch (err: any) {
        console.warn('[OpbWorkspace] Notice loading opb_mortgages:', err?.message || err);
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [
      effectiveUser,
      page,
      pageSize,
      debouncedSearch,
      filterMkOffice,
      filterBankBranch,
      filterMonth,
      filterYear,
      filterPaymentStatusPrn,
      dateFrom,
      dateTo,
      activeBranchId,
      activeBranchName,
      lifecycleTab,
      isBranchScopedViewer,
      assignedBranchMeta.name,
      applyPageSnapshot,
    ]
  );

  useEffect(() => {
    void loadOpbRecords(false);
  }, [loadOpbRecords]);

  // Keep UI strictly reconciled with PocketBase realtime deletes/changes & lightweight watermark sync on focus
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => Promise<void>) | null = null;
    let realtimeDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleRealtimeRefresh = () => {
      if (realtimeDebounceTimer) clearTimeout(realtimeDebounceTimer);
      realtimeDebounceTimer = setTimeout(() => {
        if (active) {
          void loadOpbRecords(true);
        }
      }, 350);
    };

    if (pb.authStore.isValid && pb.authStore.token) {
      pb.collection(OPB_MORTGAGES_COLLECTION)
        .subscribe('*', (event: any) => {
          if (!active) return;
          const deletedId = event?.action === 'delete' ? String(event?.record?.id || '') : '';
          if (deletedId) {
            removeLocalOpbMortgageCacheById(deletedId);
            pruneRecordFromOpbSwrCache(deletedId);
            setRecords((prev) => prev.filter((item) => String(item.id) !== deletedId));
            setTotalCount((prev) => Math.max(0, prev - 1));
            setSelectedRecordForView((prev) =>
              prev && String(prev.id) === deletedId ? null : prev
            );
            setEditingRecord((prev) =>
              prev && String(prev.id) === deletedId ? null : prev
            );
            setReportRecords((prev) =>
              prev.filter((item) => String(item.id) !== deletedId)
            );
          }
          invalidateOpbMortgageCache();
          scheduleRealtimeRefresh();
        })
        .then((unsub) => {
          if (!active) {
            void unsub().catch(() => {});
          } else {
            unsubscribe = unsub;
          }
        })
        .catch(() => {
          // Realtime optional for branch-scoped viewers or restricted proxies
        });
    }

    let lastFocusSyncAt = 0;
    const triggerFocusSync = async () => {
      const now = Date.now();
      if (!active || now - lastFocusSyncAt < 4000) return;
      lastFocusSyncAt = now;
      const syncInfo = await OpbMortgageService.checkOpbCollectionSync(effectiveUser);
      if (!active) return;
      // Only re-fetch page when PocketBase count/watermark actually changed (or probe unavailable)
      if (!syncInfo.ok || syncInfo.changed) {
        if (syncInfo.changed) {
          const openView = selectedViewRef.current;
          if (openView?.id) {
            const liveView = await OpbMortgageService.fetchOpbMortgageById(openView.id, effectiveUser);
            if (active && !liveView) {
              setSelectedRecordForView(null);
            }
          }
          const openEdit = editingRecordRef.current;
          if (openEdit?.id) {
            const liveEdit = await OpbMortgageService.fetchOpbMortgageById(openEdit.id, effectiveUser);
            if (active && !liveEdit) {
              setEditingRecord(null);
            }
          }
        }
        invalidateOpbMortgageCache();
        void loadOpbRecords(true);
      }
    };
    const handleWindowFocus = () => {
      void triggerFocusSync();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void triggerFocusSync();
      }
    };
    const handleStorage = (e: StorageEvent) => {
      if (active && e.key === OPB_LOCAL_STORAGE_KEY) {
        invalidateOpbMortgageCache();
        void loadOpbRecords(true);
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleWindowFocus);
      window.addEventListener('storage', handleStorage);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      active = false;
      if (realtimeDebounceTimer) clearTimeout(realtimeDebounceTimer);
      if (unsubscribe) {
        void unsubscribe().catch(() => {});
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleWindowFocus);
        window.removeEventListener('storage', handleStorage);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [loadOpbRecords, effectiveUser]);

  useEffect(() => {
    if (!externalActionNonce) return;
    if (externalAction === 'add') {
      setIsImportOpen(false);
      if (canMutate) {
        setIsAddOpen(true);
      } else {
        setIsAddOpen(false);
        showCleanMessage(
          'View-Only Access: Only Super Admin or Esther Jean is authorized to add or modify Opportunity Bank records.',
          'warning'
        );
      }
    } else if (externalAction === 'import') {
      setIsAddOpen(false);
      if (canMutate) {
        setIsImportOpen(true);
      } else {
        setIsImportOpen(false);
        showCleanMessage(
          'View-Only Access: Only Super Admin or Esther Jean is authorized to import Opportunity Bank records.',
          'warning'
        );
      }
    } else if (externalAction === 'workspace') {
      setIsAddOpen(false);
      setIsImportOpen(false);
    }
  }, [externalAction, externalActionNonce, canMutate]);

  // Lazy full-record hydration (fetches `metadata` only when opening Details or Edit modal)
  const openDetailsModal = useCallback(
    (rec: OpbMortgageRecord) => {
      setSelectedRecordForView(rec);
      if (!rec?.id) return;
      void OpbMortgageService.fetchOpbMortgageById(rec.id, effectiveUser).then((fullRec) => {
        if (!fullRec) {
          setSelectedRecordForView((prev) => (prev && prev.id === rec.id ? null : prev));
          setRecords((prev) => prev.filter((item) => item.id !== rec.id));
          showCleanMessage('This Opportunity Bank record is no longer in PocketBase.', 'info');
          return;
        }
        setSelectedRecordForView((prev) => (prev && prev.id === fullRec.id ? fullRec : prev));
      });
    },
    [effectiveUser]
  );

  const openEditModal = useCallback(
    (rec: OpbMortgageRecord) => {
      setEditingRecord(rec);
      if (!rec?.id) return;
      void OpbMortgageService.fetchOpbMortgageById(rec.id, effectiveUser).then((fullRec) => {
        if (!fullRec) {
          setEditingRecord((prev) => (prev && prev.id === rec.id ? null : prev));
          setRecords((prev) => prev.filter((item) => item.id !== rec.id));
          showCleanMessage('This Opportunity Bank record is no longer in PocketBase.', 'info');
          return;
        }
        setEditingRecord((prev) => (prev && prev.id === fullRec.id ? fullRec : prev));
      });
    },
    [effectiveUser]
  );

  const filteredRecords = records;
  const totalPortfolioValue = totalPortfolioLoan;
  const { totalPages, startIndex, endIndex } = useMemo(
    () => ({
      totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
      startIndex: totalCount === 0 ? 0 : (page - 1) * pageSize + 1,
      endIndex: Math.min(page * pageSize, totalCount),
    }),
    [totalCount, page, pageSize]
  );

  const handleDelete = useCallback(
    async (record: OpbMortgageRecord) => {
      if (!canModifyFtbOrOpbMortgages(effectiveUser)) {
        showCleanMessage(
          'View-Only Access: Only Super Admin or Esther Jean is authorized to delete Opportunity Bank records.',
          'warning'
        );
        return;
      }
      setDeletingId(record.id);
      try {
        const ok = await OpbMortgageService.deleteOpbMortgage(record.id, effectiveUser, record);
        if (ok) {
          pruneRecordFromOpbSwrCache(record.id);
          setRecords((prev) => prev.filter((item) => String(item.id) !== String(record.id)));
          setSelectedRecordForView((prev) =>
            prev && String(prev.id) === String(record.id) ? null : prev
          );
          setTotalCount((prev) => Math.max(0, prev - 1));
          showCleanMessage('Opportunity Bank record removed.', 'success');
          if (records.length <= 1 && page > 1) {
            setPage((p) => Math.max(1, p - 1));
          } else {
            void loadOpbRecords(true);
          }
        }
      } finally {
        setDeletingId(null);
      }
    },
    [effectiveUser, records.length, page, loadOpbRecords]
  );

  const handleConfirmLifecycle = useCallback(
    async (payload: { settled_date?: string; settlement_ref?: string; reason?: string }) => {
      if (!settlementModalState) return;
      const { mode, record } = settlementModalState;
      const result =
        mode === 'settle'
          ? await OpbMortgageService.markOpbMortgageSettled(
              record.id,
              {
                settled_date: payload.settled_date,
                settlement_ref: payload.settlement_ref,
              },
              effectiveUser,
              record
            )
          : await OpbMortgageService.reopenOpbMortgageToActive(
              record.id,
              payload.reason,
              effectiveUser,
              record
            );

      if (!result.success || !result.data) {
        throw new Error(
          result.error ||
            result.cloudError ||
            'Unable to update Opportunity Bank mortgage settlement status.'
        );
      }

      if (result.cloudSaved === false && result.cloudError) {
        setSyncNotice(result.cloudError);
      } else if (result.cloudSaved) {
        setSyncNotice(null);
      }

      const updatedLifecycleRecord = result.data;
      setSelectedRecordForView((prev) =>
        prev && String(prev.id) === String(record.id) ? updatedLifecycleRecord : prev
      );
      setSettlementModalState(null);
      showCleanMessage(
        mode === 'settle'
          ? `${record.borrower_name || 'Mortgage file'} marked as Settled and moved to Settled Mortgages.`
          : `${record.borrower_name || 'Mortgage file'} reopened to Active Mortgages.`,
        'success'
      );
      invalidateOpbMortgageCache();
      void loadOpbRecords(true);
    },
    [settlementModalState, effectiveUser, loadOpbRecords]
  );

  const fetchFilteredOpbRecords = useCallback(async (): Promise<OpbMortgageRecord[]> => {
    const allRecords = await OpbMortgageService.fetchOpbMortgages(effectiveUser, {
      branchId: activeBranchId,
      branchName: activeBranchName,
      includeMetadata: false,
      forceRefresh: true,
    });

    const needle = (debouncedSearch || searchQuery.trim()).toLowerCase();
    return allRecords.filter((rec) => {
      if (
        !matchesMortgagePeriodFilters(rec, {
          month: filterMonth,
          year: filterYear,
          dateFrom,
          dateTo,
        })
      ) {
        return false;
      }
      if (filterMkOffice && !matchesMkOfficeFilter(rec, filterMkOffice)) {
        return false;
      }
      if (filterBankBranch && !matchesBankBranchFilter(rec, filterBankBranch)) {
        return false;
      }
      if (filterPaymentStatusPrn && !matchesPaymentStatusPrnFilter(rec, filterPaymentStatusPrn)) {
        return false;
      }
      if (!needle) return true;
      const haystack = [
        rec.prn,
        rec.borrower_name,
        rec.type_of_mortgage,
        rec.bank_branch_station,
        rec.firm_branch_station,
        rec.branch_name,
        rec.property_description,
        rec.status_of_payment,
        extractRecordPrnStatus(rec),
        rec.month_sheet,
        rec.record_year,
        rec.comments,
        rec.file_lifecycle_status,
        rec.settlement_ref,
        rec.settled_by,
      ]
        .map((v) => String(v || '').toLowerCase())
        .join(' ');
      return haystack.includes(needle);
    });
  }, [
    effectiveUser,
    activeBranchId,
    activeBranchName,
    debouncedSearch,
    searchQuery,
    filterMkOffice,
    filterBankBranch,
    filterMonth,
    filterYear,
    filterPaymentStatusPrn,
    dateFrom,
    dateTo,
  ]);

  const handleOpenReport = async () => {
    setReportLoading(true);
    try {
      const matching = await fetchFilteredOpbRecords();
      if (matching.length === 0) {
        showCleanMessage('No Opportunity Bank records match the selected filters for this report.', 'warning');
        return;
      }
      setReportLifecycleScope('all');
      setReportRecords(matching);
      setIsReportOpen(true);
    } catch (err: any) {
      console.error('[OpbWorkspace] Report load failed:', err);
      showCleanMessage(err?.message || 'Failed to generate Opportunity Bank report.', 'warning');
    } finally {
      setReportLoading(false);
    }
  };

  const handleExportExcel = async (overrideRows?: OpbMortgageRecord[]) => {
    setExporting(true);
    try {
      const rowsToExport = overrideRows || (await fetchFilteredOpbRecords());

      if (rowsToExport.length === 0) {
        showCleanMessage('No Opportunity Bank records available to export for the active filters.', 'warning');
        return;
      }

      const headers = [
        'Date of Instruction',
        'PRN',
        'Borrower Name',
        'Property Description',
        'Bank Branch Station',
        'MK Firm Branch',
        'Loan Amount',
        'Type of mortgage',
        'Stamp Duty',
        'Extra Copies',
        'Registration Fee',
        'Other Fees',
        'Bank Charges',
        'Transport',
        'Total Disbursements',
        'Legal Fees',
        'VAT 18%',
        'Grand Total',
        'Amount Paid',
        'Due Bal',
        'Status of Payment',
        'PRN Status',
        'File Lifecycle',
        'Settled Date',
        'Settlement Ref',
        'Settled By',
        'Date of Payment',
        'Date of Return',
        'Month Sheet',
        'Record Year',
        'Comments / Remarks',
      ];

      const sheetData: any[][] = [
        headers,
        ...rowsToExport.map((rec) => {
          const paymentStatus = normalizeOpbPaymentStatus(
            rec.status_of_payment,
            Number(rec.amount_paid || 0),
            Number(rec.grand_total || 0),
            rec.date_of_payment || ''
          );
          const instructionDate = formatDateShort(rec.date_of_instruction || rec.date_of_receipt);
          const period = getRecordDerivedPeriod(rec);
          const dueBal = computeDueBalance(rec.grand_total, rec.amount_paid);
          const lifecycle = extractMortgageLifecycleState(rec);
          return [
            instructionDate === '-' ? '' : instructionDate,
            String(rec.prn || ''),
            String(rec.borrower_name || ''),
            String(rec.property_description || ''),
            String(rec.bank_branch_station || ''),
            String(rec.firm_branch_station || rec.branch_name || ''),
            Number(rec.loan_amount || 0),
            String(rec.type_of_mortgage || ''),
            Number(rec.stamp_duty || 0),
            Number(rec.extra_copies || 0),
            Number(rec.registration_fee || 0),
            Number(rec.other_fees || 0),
            Number(rec.bank_charges || 0),
            Number(rec.transport || 0),
            Number(rec.total_disbursements || 0),
            Number(rec.legal_fees || 0),
            Number(rec.vat_18 || 0),
            Number(rec.grand_total || 0),
            Number(rec.amount_paid || 0),
            dueBal <= 0 ? 'Nil' : dueBal,
            paymentStatus,
            extractRecordPrnStatus(rec),
            lifecycle.file_lifecycle_status === 'settled' ? 'Settled' : 'Active',
            lifecycle.settled_date || '',
            lifecycle.settlement_ref || '',
            lifecycle.settled_by || '',
            formatDateShort(rec.date_of_payment) === '-' ? '' : formatDateShort(rec.date_of_payment),
            formatDateShort(rec.date_of_return) === '-' ? '' : formatDateShort(rec.date_of_return),
            period.month_sheet || String(rec.month_sheet || ''),
            period.record_year || rec.record_year || '',
            String(rec.comments || ''),
          ];
        }),
      ];

      const ws = XLSX.utils.aoa_to_sheet(sheetData);
      // Preserve PRN values as exact strings in Excel (column index 1)
      for (let r = 1; r < sheetData.length; r++) {
        const cellAddr = XLSX.utils.encode_cell({ r, c: 1 });
        if (ws[cellAddr]) {
          ws[cellAddr].t = 's';
          ws[cellAddr].z = '@';
          ws[cellAddr].v = String(sheetData[r][1] ?? '');
        }
      }

      ws['!cols'] = [
        { wch: 16 }, // Date of Instruction
        { wch: 22 }, // PRN
        { wch: 28 }, // Borrower Name
        { wch: 30 }, // Property Description
        { wch: 20 }, // Bank Branch Station
        { wch: 22 }, // MK Firm Branch
        { wch: 16 }, // Loan Amount
        { wch: 22 }, // Type of mortgage
        { wch: 14 }, // Stamp Duty
        { wch: 14 }, // Extra Copies
        { wch: 16 }, // Registration Fee
        { wch: 14 }, // Other Fees
        { wch: 14 }, // Bank Charges
        { wch: 14 }, // Transport
        { wch: 18 }, // Total Disbursements
        { wch: 16 }, // Legal Fees
        { wch: 14 }, // VAT 18%
        { wch: 16 }, // Grand Total
        { wch: 16 }, // Amount Paid
        { wch: 16 }, // Due Bal
        { wch: 18 }, // Status of Payment
        { wch: 20 }, // PRN Status
        { wch: 14 }, // File Lifecycle
        { wch: 14 }, // Settled Date
        { wch: 22 }, // Settlement Ref
        { wch: 20 }, // Settled By
        { wch: 16 }, // Date of Payment
        { wch: 16 }, // Date of Return
        { wch: 14 }, // Month Sheet
        { wch: 12 }, // Record Year
        { wch: 30 }, // Comments
      ];

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'OPB Mortgages');
      const stamp = new Date().toISOString().slice(0, 10);
      XLSX.writeFile(wb, `OPB_Mortgages_${stamp}.xlsx`);
      showCleanMessage(
        `Exported ${rowsToExport.length.toLocaleString()} Opportunity Bank record(s) to Excel.`,
        'success'
      );
    } catch (err: any) {
      console.error('[OpbWorkspace] Excel export failed:', err);
      showCleanMessage(err?.message || 'Failed to export Opportunity Bank register.', 'warning');
    } finally {
      setExporting(false);
    }
  };

  const displayedReportRecords = useMemo(
    () =>
      reportRecords.filter((rec) =>
        matchesMortgageLifecycleFilter(rec, reportLifecycleScope)
      ),
    [reportRecords, reportLifecycleScope]
  );

  const reportLifecycleCounts = useMemo(() => {
    let active = 0;
    let settled = 0;
    for (const rec of reportRecords) {
      if (normalizeMortgageLifecycleStatus(rec.file_lifecycle_status) === 'settled') {
        settled += 1;
      } else {
        active += 1;
      }
    }
    return { active, settled, all: reportRecords.length };
  }, [reportRecords]);

  const handleExportReportCsv = () => {
    if (displayedReportRecords.length === 0) return;
    const headers = [
      'Date of Instruction',
      'Period',
      'PRN',
      'Borrower Name',
      'Property Description',
      'Bank Branch',
      'MK Firm Branch',
      'Loan Amount (UGX)',
      'Type of mortgage',
      'Total Disbursements (UGX)',
      'Legal Fees (UGX)',
      'VAT 18% (UGX)',
      'Grand Total (UGX)',
      'Amount Paid (UGX)',
      'Due Bal (UGX)',
      'Status of Payment',
      'PRN Status',
      'File Lifecycle',
      'Settled Date',
      'Settlement Ref',
      'Settled By',
      'Date of Payment',
      'Date of Return',
      'Comments / Remarks',
    ];
    const rows = displayedReportRecords.map((rec) => {
      const period = getRecordDerivedPeriod(rec);
      const instr = formatDateShort(rec.date_of_instruction || rec.date_of_receipt);
      const paymentStatus = normalizeOpbPaymentStatus(
        rec.status_of_payment,
        Number(rec.amount_paid || 0),
        Number(rec.grand_total || 0),
        rec.date_of_payment || ''
      );
      const dueBal = computeDueBalance(rec.grand_total, rec.amount_paid);
      const lifecycle = extractMortgageLifecycleState(rec);
      return [
        instr === '-' ? '' : instr,
        [period.month_sheet || rec.month_sheet, period.record_year || rec.record_year].filter(Boolean).join(' '),
        String(rec.prn || ''),
        String(rec.borrower_name || ''),
        String(rec.property_description || ''),
        String(rec.bank_branch_station || ''),
        String(rec.firm_branch_station || rec.branch_name || ''),
        Number(rec.loan_amount || 0),
        String(rec.type_of_mortgage || ''),
        Number(rec.total_disbursements || 0),
        Number(rec.legal_fees || 0),
        Number(rec.vat_18 || 0),
        Number(rec.grand_total || 0),
        Number(rec.amount_paid || 0),
        dueBal <= 0 ? 'Nil' : dueBal,
        paymentStatus,
        extractRecordPrnStatus(rec),
        lifecycle.file_lifecycle_status === 'settled' ? 'Settled' : 'Active',
        lifecycle.settled_date || '',
        lifecycle.settlement_ref || '',
        lifecycle.settled_by || '',
        formatDateShort(rec.date_of_payment) === '-' ? '' : formatDateShort(rec.date_of_payment),
        formatDateShort(rec.date_of_return) === '-' ? '' : formatDateShort(rec.date_of_return),
        String(rec.comments || ''),
      ];
    });
    const csvContent = [headers, ...rows]
      .map((line) => line.map((cell) => escapeCsvCell(cell)).join(','))
      .join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `OPB_Report_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const reportSummary = useMemo(() => {
    return displayedReportRecords.reduce(
      (acc, rec) => {
        acc.loan += Number(rec.loan_amount || 0);
        acc.disbursements += Number(rec.total_disbursements || 0);
        acc.legalFees += Number(rec.legal_fees || 0);
        acc.vat += Number(rec.vat_18 || 0);
        acc.grandTotal += Number(rec.grand_total || 0);
        acc.amountPaid += Number(rec.amount_paid || 0);
        acc.dueBalance += computeDueBalance(rec.grand_total, rec.amount_paid);
        const st = normalizeOpbPaymentStatus(
          rec.status_of_payment,
          Number(rec.amount_paid || 0),
          Number(rec.grand_total || 0),
          rec.date_of_payment || ''
        );
        if (st === 'Paid') acc.paidCount += 1;
        else if (st === 'Partially Paid') acc.partialCount += 1;
        else acc.unpaidCount += 1;
        return acc;
      },
      {
        loan: 0,
        disbursements: 0,
        legalFees: 0,
        vat: 0,
        grandTotal: 0,
        amountPaid: 0,
        dueBalance: 0,
        paidCount: 0,
        partialCount: 0,
        unpaidCount: 0,
      }
    );
  }, [displayedReportRecords]);

  const totalAcrossLifecycles = activeCount + settledCount;

  return (
    <>
    <div className={`${isReportOpen ? 'no-print ' : ''}p-3 sm:p-5 max-w-[1600px] mx-auto space-y-4 w-full min-w-0`}>
      {/* Header */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 bg-white dark:bg-[#1D232A] p-5 sm:p-6 rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_2px_rgba(29,45,62,0.04)] w-full min-w-0">
        <div className="flex flex-wrap items-center gap-3 sm:gap-4 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="px-3 py-1.5 rounded-md border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-xs sm:text-sm font-medium flex items-center gap-1.5 transition shrink-0 cursor-pointer"
          >
            <span>←</span>
            <span>Back to Portfolios</span>
          </button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg sm:text-xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                Opportunity Bank (OPB)
              </h1>
              <span className="text-xs text-[#0070F2] dark:text-[#4DB1FF] font-semibold whitespace-nowrap tabular-nums">
                · {totalCount.toLocaleString()}{' '}
                {lifecycleTab === 'active'
                  ? totalCount === 1
                    ? 'Active Record'
                    : 'Active Records'
                  : lifecycleTab === 'settled'
                    ? totalCount === 1
                      ? 'Settled Record'
                      : 'Settled Records'
                    : totalCount === 1
                      ? 'Record'
                      : 'Records'}
              </span>
              {!canMutate && (
                <span className="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/70 text-[11px] font-semibold text-amber-800 dark:text-amber-300 whitespace-nowrap">
                  View-Only Access
                </span>
              )}
            </div>
            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
              Independent OPB Mortgage Module ·{' '}
              {canMutate
                ? isStrictSuper
                  ? 'Full Edit & Custody Access (Super Admin)'
                  : 'Full Edit & Custody Access (Esther Jean)'
                : 'View-Only Mode (Creates, edits & deletes restricted to Super Admin & Esther Jean)'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full lg:w-auto lg:justify-end">
          {canViewPortfolioValue && (
            <div className="text-left sm:text-right sm:border-r sm:border-[#E5E8EC] dark:sm:border-[#2E3742] sm:pr-4 mr-auto lg:mr-0">
              <span className="text-xs text-[#556B82] dark:text-[#8A9DB2] block">
                {lifecycleTab === 'settled'
                  ? 'Settled Portfolio Value'
                  : lifecycleTab === 'active'
                    ? 'Active Portfolio Value'
                    : 'Total Portfolio Value'}
              </span>
              <span className="text-sm font-bold text-[#0070F2] dark:text-[#4DB1FF] font-mono tabular-nums whitespace-nowrap">
                {totalPortfolioValue > 0
                  ? `UGX ${(totalPortfolioValue / 1e9).toFixed(2)}B`
                  : 'UGX 0'}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              invalidateOpbMortgageCache();
              void loadOpbRecords(true);
            }}
            disabled={loading}
            title="Refresh records from central database"
            className="px-3 py-2 border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#171C22] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-[#1D2D3E] dark:text-[#EAECEE] rounded-md text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleOpenReport}
            disabled={reportLoading || loading || (totalCount === 0 && totalAcrossLifecycles === 0)}
            className="px-3.5 py-2 border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#171C22] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-[#1D2D3E] dark:text-[#EAECEE] rounded-md text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {reportLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Printer className="w-3.5 h-3.5" />
            )}
            <span>Generate Report</span>
          </button>

          <button
            type="button"
            onClick={() => handleExportExcel()}
            disabled={exporting || loading || (totalCount === 0 && totalAcrossLifecycles === 0)}
            className="px-3.5 py-2 border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#171C22] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-[#1D2D3E] dark:text-[#EAECEE] rounded-md text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {exporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>Export Excel</span>
          </button>

          {canMutate && (
            <>
              <input
                ref={excelFileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                className="sr-only"
                aria-label="Import Opportunity Bank Excel file"
                onChange={(e) => {
                  const picked = e.target.files?.[0] || null;
                  e.target.value = '';
                  if (picked) {
                    setSelectedImportFile(picked);
                    setIsImportOpen(true);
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

              <button
                type="button"
                onClick={() => setIsAddOpen(true)}
                className="px-4 py-2 bg-[#0070F2] hover:bg-[#0057D2] active:bg-[#0040B0] text-white rounded-md text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap cursor-pointer"
              >
                <span>+</span>
                <span>Add Mortgage File</span>
              </button>
            </>
          )}
        </div>
      </div>

      {syncNotice && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 text-xs text-amber-950 shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-amber-900">Central Database Sync Notice</p>
                <p className="text-amber-800 mt-0.5">{syncNotice}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSyncNotice(null)}
              className="p-1 text-amber-700 hover:text-amber-950 rounded-lg hover:bg-amber-100 transition shrink-0"
              aria-label="Dismiss notice"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Active vs. Settled Lifecycle Tabs */}
      <div className="bg-white dark:bg-[#1D232A] px-3.5 py-2.5 rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] flex flex-wrap items-center justify-between gap-2.5">
        <div className="inline-flex items-center rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] p-1 border border-[#D9DFE6] dark:border-[#2E3742] gap-1">
          <button
            type="button"
            onClick={() => setLifecycleTab('active')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
              lifecycleTab === 'active'
                ? 'bg-white dark:bg-[#24394E] text-[#0070F2] dark:text-[#4DB1FF] shadow-xs border border-[#D9DFE6] dark:border-[#3A4D61]'
                : 'text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
            }`}
          >
            <span>Active Mortgages</span>
            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono tabular-nums">
              {activeCount.toLocaleString()}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setLifecycleTab('settled')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
              lifecycleTab === 'settled'
                ? 'bg-white dark:bg-[#24394E] text-emerald-700 dark:text-emerald-400 shadow-xs border border-[#D9DFE6] dark:border-[#3A4D61]'
                : 'text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
            }`}
          >
            <FileCheck2 className="w-3.5 h-3.5" />
            <span>Settled Mortgages</span>
            <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-mono tabular-nums">
              {settledCount.toLocaleString()}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setLifecycleTab('all')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
              lifecycleTab === 'all'
                ? 'bg-white dark:bg-[#24394E] text-[#1D2D3E] dark:text-[#EAECEE] shadow-xs border border-[#D9DFE6] dark:border-[#3A4D61]'
                : 'text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
            }`}
          >
            <span>All</span>
            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono tabular-nums">
              {totalAcrossLifecycles.toLocaleString()}
            </span>
          </button>
        </div>
        <span className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
          {lifecycleTab === 'active'
            ? 'Showing active files only · Settled files remain included in exports, reports & audit logs'
            : lifecycleTab === 'settled'
              ? 'Showing settled loan/client files · Separate from fee payment status'
              : 'Showing both Active and Settled files'}
        </span>
      </div>

      {/* Search & Period Filters */}
      {(totalCount > 0 || totalAcrossLifecycles > 0 || records.length > 0 || hasActiveFilters) && (
        <div className="bg-white dark:bg-[#1D232A] p-3.5 rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 flex-1 min-w-[220px] bg-[#F5F6F7] dark:bg-[#171C22] px-3 py-1.5 rounded-md border border-[#D9DFE6] dark:border-[#2E3742]">
            <Search className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search PRN, Borrower Name, Type of Mortgage, Bank Branch, Status, or Comments..."
              className="w-full bg-transparent text-xs text-[#1D2D3E] dark:text-[#EAECEE] placeholder:text-slate-400 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <select
            aria-label="Filter by MK Office"
            title={
              isBranchScopedViewer
                ? `Locked to your assigned branch (${assignedBranchMeta.name})`
                : 'Filter by MK Office'
            }
            disabled={isBranchScopedViewer}
            value={isBranchScopedViewer ? assignedBranchMeta.name : filterMkOffice}
            onChange={(e) => {
              if (isBranchScopedViewer) return;
              setFilterMkOffice(e.target.value);
            }}
            className={`bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-2.5 py-1.5 text-xs font-medium text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2] ${
              isBranchScopedViewer ? 'opacity-75 cursor-not-allowed' : ''
            }`}
          >
            {!isBranchScopedViewer && <option value="">All MK Offices</option>}
            {(isBranchScopedViewer ? [assignedBranchMeta.name] : availableMkOffices).map((office) => (
              <option key={office} value={office}>
                {office}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Bank Branch"
            title="Filter by Bank Branch"
            value={filterBankBranch}
            onChange={(e) => setFilterBankBranch(e.target.value)}
            className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-2.5 py-1.5 text-xs font-medium text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
          >
            <option value="">All Bank Branches</option>
            {availableBankBranches.map((branchLabel) => (
              <option key={branchLabel} value={branchLabel}>
                {branchLabel}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by month"
            value={filterMonth}
            onChange={(e) => setFilterMonth(e.target.value)}
            className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-2.5 py-1.5 text-xs font-medium text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
          >
            <option value="">All Months</option>
            {CANONICAL_MONTHS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by year"
            value={filterYear}
            onChange={(e) => setFilterYear(e.target.value)}
            className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-2.5 py-1.5 text-xs font-mono tabular-nums font-medium text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
          >
            <option value="">All Years</option>
            {availableYears.map((y) => (
              <option key={y} value={String(y)}>
                {y}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by PRN Status"
            title="Filter by PRN Status"
            value={filterPaymentStatusPrn}
            onChange={(e) => setFilterPaymentStatusPrn(e.target.value)}
            className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-2.5 py-1.5 text-xs font-medium text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
          >
            <option value="">All PRN Statuses</option>
            {PRN_PAYMENT_STATUS_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-[11px] font-medium text-[#556B82] dark:text-[#8A9DB2] whitespace-nowrap">
              Dates:
            </span>
            <input
              type="date"
              aria-label="Filter from instruction date"
              title="Instruction Date From"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-2 py-1 text-xs font-mono tabular-nums text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
            />
            <span className="text-[#556B82] dark:text-[#8A9DB2]">–</span>
            <input
              type="date"
              aria-label="Filter to instruction date"
              title="Instruction Date To"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-2 py-1 text-xs font-mono tabular-nums text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
            />
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="px-2.5 py-1.5 rounded-md border border-[#D9DFE6] dark:border-[#2E3742] text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-xs font-medium inline-flex items-center gap-1 transition cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset</span>
            </button>
          )}
        </div>
      )}

      {/* Independent OPB Register Table */}
      <div className="bg-white dark:bg-[#1D232A] rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden w-full min-w-0">
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center text-slate-500 dark:text-slate-400 gap-2 text-xs">
            <Loader2 className="w-5 h-5 animate-spin text-[#0070F2]" />
            <span>Loading Opportunity Bank register...</span>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="py-16 px-6 text-center space-y-2.5">
            <div className="w-11 h-11 mx-auto rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400">
              <Database className="w-5 h-5" />
            </div>
            <h2 className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
              {!hasActiveFilters
                ? lifecycleTab === 'settled'
                  ? 'No Settled Opportunity Bank Mortgages Yet'
                  : lifecycleTab === 'active' && settledCount > 0
                    ? 'No Active Opportunity Bank Mortgages Remaining'
                    : 'No Opportunity Bank Records Yet'
                : 'No Matching Opportunity Bank Records'}
            </h2>
            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] max-w-lg mx-auto leading-relaxed">
              {!hasActiveFilters
                ? lifecycleTab === 'settled'
                  ? 'Files confirmed as settled move here from Active Mortgages while remaining included in exports, reports, and audit logs.'
                  : lifecycleTab === 'active' && settledCount > 0
                    ? `All ${settledCount.toLocaleString()} Opportunity Bank file(s) are currently in Settled Mortgages.`
                    : `Click "+ Add Mortgage File" or "Import Excel" to add Opportunity Bank records in the dedicated ${OPB_MORTGAGES_COLLECTION} register.`
                : 'Try adjusting your MK Office, Bank Branch, Month, Year, Dates, or Search filters to view matching Opportunity Bank records.'}
            </p>
            {!hasActiveFilters && lifecycleTab === 'active' && settledCount > 0 && (
              <button
                type="button"
                onClick={() => setLifecycleTab('settled')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 transition cursor-pointer"
              >
                <FileCheck2 className="w-3.5 h-3.5" />
                <span>View Settled Mortgages ({settledCount.toLocaleString()})</span>
              </button>
            )}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-[#D9DFE6] dark:border-[#2E3742] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 transition cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Filters</span>
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse table-auto">
                <thead className="bg-[#F5F6F7] dark:bg-[#171C22] border-b border-[#D9DFE6] dark:border-[#2E3742] text-[#556B82] dark:text-[#8A9DB2] uppercase tracking-wide text-[10.5px] leading-snug">
                  <tr>
                    <th className="py-2.5 px-2 font-semibold text-center align-bottom whitespace-nowrap tabular-nums w-10">
                      No.
                    </th>
                    <th className="py-2.5 px-2.5 font-semibold text-left align-bottom whitespace-normal w-[100px]">
                      Date of Instruction
                    </th>
                    <th className="py-2.5 px-3 font-semibold text-left align-bottom whitespace-normal min-w-[260px] max-w-[380px]">
                      Borrower / Client Name &amp; Description
                    </th>
                    <th className="py-2.5 px-2.5 font-semibold text-left align-bottom whitespace-normal min-w-[115px] max-w-[145px]">
                      Type of Mortgage
                    </th>
                    <th className="py-2.5 px-2.5 font-semibold text-right align-bottom whitespace-nowrap tabular-nums">
                      Loan Amount (UGX)
                    </th>
                    <th className="py-2.5 px-3 font-semibold text-left align-bottom whitespace-nowrap min-w-[165px] max-w-[220px]">
                      PRN
                    </th>
                    <th className="py-2.5 px-2.5 font-semibold text-left align-bottom whitespace-nowrap w-[96px]">
                      PRN Status
                    </th>
                    <th className="py-2.5 px-2.5 font-semibold text-right align-bottom whitespace-nowrap tabular-nums">
                      Grand Total (UGX)
                    </th>
                    <th className="py-2.5 px-2.5 font-bold text-right align-bottom whitespace-nowrap tabular-nums text-emerald-800 dark:text-emerald-300">
                      Amount Paid (UGX)
                    </th>
                    <th className="py-2.5 px-2.5 font-semibold text-right align-bottom whitespace-nowrap tabular-nums text-amber-800 dark:text-amber-300">
                      Due Bal (UGX)
                    </th>
                    <th className="py-2.5 px-2.5 font-semibold text-left align-bottom whitespace-normal w-[104px]">
                      Status of Payment
                    </th>
                    {showActionsColumn && (
                      <th className="py-2.5 px-2.5 font-semibold text-right align-bottom whitespace-nowrap w-[92px]">
                        Actions
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EBEEF2] dark:divide-[#2E3742] leading-snug">
                  {filteredRecords.map((rec, idx) => {
                    const rowNumber = (page - 1) * pageSize + idx + 1;
                    const formattedInstructionDate = formatDateShort(
                      rec.date_of_instruction || rec.date_of_receipt
                    );
                    const prnParts = splitOpbPrns(rec.prn);
                    const prnStatus = extractRecordPrnStatus(rec);
                    const paymentStatus = normalizeOpbPaymentStatus(
                      rec.status_of_payment,
                      Number(rec.amount_paid || 0),
                      Number(rec.grand_total || 0),
                      rec.date_of_payment || ''
                    );
                    const statusColorClass =
                      paymentStatus === 'Paid'
                        ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                        : paymentStatus === 'Partially Paid'
                          ? 'text-amber-700 dark:text-amber-400 font-semibold'
                          : 'text-rose-700 dark:text-rose-400 font-semibold';
                    const lifecycleState = extractMortgageLifecycleState(rec);
                    const isSettledRecord = lifecycleState.file_lifecycle_status === 'settled';

                    return (
                      <tr
                        key={rec.id}
                        tabIndex={0}
                        onClick={() => openDetailsModal(rec)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openDetailsModal(rec);
                          }
                        }}
                        title="Click to view mortgage file details"
                        className="hover:bg-[#F5F6F7]/80 dark:hover:bg-[#24394E]/30 transition-colors cursor-pointer focus:outline-none focus:bg-[#EBF5FF]/60 dark:focus:bg-[#24394E]/40"
                      >
                        <td className="py-2.5 px-2 text-center align-top font-mono text-xs tabular-nums text-[#556B82] dark:text-[#8A9DB2] whitespace-nowrap w-10">
                          {rowNumber}
                        </td>
                        <td className="py-2.5 px-2.5 text-left align-top font-mono text-xs tabular-nums text-[#556B82] dark:text-[#8A9DB2] whitespace-nowrap w-[100px]">
                          {formattedInstructionDate}
                        </td>
                        <td className="py-2.5 px-3 text-left align-top whitespace-normal min-w-[260px] max-w-[380px]">
                          <div
                            className="text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] leading-snug break-words"
                            title={rec.borrower_name || undefined}
                          >
                            {rec.borrower_name || '-'}
                          </div>
                          {rec.property_description && (
                            <div
                              className="text-[11.5px] text-[#556B82] dark:text-[#8A9DB2] mt-1 leading-snug line-clamp-3 break-words"
                              title={rec.property_description}
                            >
                              {rec.property_description}
                            </div>
                          )}
                          {rec.comments && (
                            <div
                              className="text-[11.5px] text-blue-600 dark:text-blue-400 mt-1 italic leading-snug line-clamp-3 break-words"
                              title={rec.comments}
                            >
                              Note: {rec.comments}
                            </div>
                          )}
                          {isSettledRecord && (
                            <div
                              className="text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-400 mt-1 leading-snug truncate"
                              title={[
                                'Settled',
                                lifecycleState.settled_date,
                                lifecycleState.settlement_ref
                                  ? `Ref: ${lifecycleState.settlement_ref}`
                                  : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            >
                              Settled
                              {lifecycleState.settled_date ? ` · ${lifecycleState.settled_date}` : ''}
                              {lifecycleState.settlement_ref
                                ? ` · ${lifecycleState.settlement_ref}`
                                : ''}
                            </div>
                          )}
                        </td>
                        <td
                          className="py-2.5 px-2.5 text-left align-top text-xs text-[#1D2D3E] dark:text-[#EAECEE] whitespace-normal break-words min-w-[115px] max-w-[145px] leading-snug"
                          title={rec.type_of_mortgage || undefined}
                        >
                          <span className="line-clamp-2">{rec.type_of_mortgage || '-'}</span>
                        </td>
                        <td className="py-2.5 px-2.5 text-right align-top font-mono text-xs tabular-nums font-semibold text-[#1D2D3E] dark:text-[#EAECEE] whitespace-nowrap">
                          {formatTableAmount(rec.loan_amount)}
                        </td>
                        <td className="py-2.5 px-3 text-left align-top font-mono text-xs tabular-nums font-semibold text-[#0070F2] dark:text-[#4DB1FF] whitespace-normal min-w-[165px] max-w-[220px]">
                          {prnParts.length > 0 ? (
                            <div className="flex flex-col items-start gap-1">
                              {prnParts.map((part, prnIdx) => (
                                <span
                                  key={`${rec.id}-prn-${prnIdx}`}
                                  className="leading-snug break-words"
                                >
                                  {part}
                                </span>
                              ))}
                            </div>
                          ) : (
                            '-'
                          )}
                        </td>
                        <td className="py-2.5 px-2.5 text-left align-top text-xs whitespace-nowrap w-[96px]">
                          {prnStatus ? (
                            <span
                              className={
                                prnStatus === 'Verified'
                                  ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                  : 'text-amber-700 dark:text-amber-400 font-semibold'
                              }
                            >
                              {prnStatus}
                            </span>
                          ) : (
                            <span className="text-[#556B82] dark:text-[#8A9DB2]">-</span>
                          )}
                        </td>
                        <td className="py-2.5 px-2.5 text-right align-top font-mono text-xs tabular-nums font-semibold text-[#1D2D3E] dark:text-[#EAECEE] whitespace-nowrap">
                          {formatTableAmount(rec.grand_total)}
                        </td>
                        <td className="py-2.5 px-2.5 text-right align-top font-mono text-xs tabular-nums font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          {formatTableAmount(rec.amount_paid)}
                        </td>
                        {(() => {
                          const dueBal = computeDueBalance(rec.grand_total, rec.amount_paid);
                          return (
                            <td className="py-2.5 px-2.5 text-right align-top font-mono text-xs tabular-nums whitespace-nowrap">
                              {dueBal <= 0 ? (
                                <span className="font-bold text-emerald-600 dark:text-emerald-400">
                                  Nil
                                </span>
                              ) : (
                                <span className="font-semibold text-amber-700 dark:text-amber-300">
                                  {formatTableDueBalance(dueBal)}
                                </span>
                              )}
                            </td>
                          );
                        })()}
                        <td
                          className={`py-2.5 px-2.5 text-left align-top text-xs whitespace-nowrap w-[104px] ${statusColorClass}`}
                        >
                          {paymentStatus}
                        </td>
                        {showActionsColumn && (
                          <td
                            className="py-2.5 px-2.5 text-right align-top whitespace-nowrap w-[92px]"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {!isSettledRecord && canMarkSettled && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSettlementModalState({ mode: 'settle', record: rec });
                                  }}
                                  className="p-1.5 rounded border border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition cursor-pointer"
                                  title="Mark as Settled"
                                >
                                  <FileCheck2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {isSettledRecord && canReopenSettled && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSettlementModalState({ mode: 'reopen', record: rec });
                                  }}
                                  className="p-1.5 rounded border border-amber-200 dark:border-amber-800/70 text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 transition cursor-pointer"
                                  title="Reopen to Active (Approver / Super Admin)"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {canMutate && (
                                <>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openEditModal(rec);
                                    }}
                                    className="p-1.5 rounded border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 transition cursor-pointer"
                                    title="Edit record"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={deletingId === rec.id}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleDelete(rec);
                                    }}
                                    className="p-1.5 rounded border border-rose-200 dark:border-rose-800/70 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer disabled:opacity-45"
                                    title="Delete record"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="px-3 sm:px-4 py-2 border-t border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/70 dark:bg-[#171C22] flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-3 text-[#556B82] dark:text-[#8A9DB2]">
                <span className="font-mono tabular-nums">
                  Showing{' '}
                  <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">
                    {startIndex}–{endIndex}
                  </strong>{' '}
                  of{' '}
                  <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">
                    {totalCount.toLocaleString()}
                  </strong>{' '}
                  records
                </span>

                <label className="inline-flex items-center gap-1.5">
                  <span>Rows:</span>
                  <select
                    aria-label="Rows per page"
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(1);
                    }}
                    className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-2 py-1 text-xs font-mono tabular-nums text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </label>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1 || loading}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#EBEEF2] dark:hover:bg-[#24394E]/40 text-xs font-semibold disabled:opacity-45 disabled:cursor-not-allowed transition whitespace-nowrap cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Previous</span>
                </button>

                <span className="px-2 text-xs font-mono tabular-nums text-[#556B82] dark:text-[#8A9DB2] whitespace-nowrap">
                  Page <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">{page}</strong> of{' '}
                  <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">{totalPages}</strong>
                </span>

                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages || loading}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#EBEEF2] dark:hover:bg-[#24394E]/40 text-xs font-semibold disabled:opacity-45 disabled:cursor-not-allowed transition whitespace-nowrap cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Independent OPB Create Modal */}
      {canMutate && isAddOpen && (
        <OpbMortgageFormModal
          key="opb-add"
          existingBankBranches={availableBankBranches}
          currentUser={currentUser}
          onClose={() => setIsAddOpen(false)}
          onSuccess={(savedRecord, meta) => {
            if (savedRecord) {
              setRecords((prev) => {
                const exists = prev.some((item) => String(item.id) === String(savedRecord.id));
                return exists ? prev : [savedRecord, ...prev];
              });
              if (savedRecord.bank_branch_station) {
                setAvailableBankBranches((prev) =>
                  mergeDistinctBankBranches(prev, [savedRecord.bank_branch_station])
                );
              }
            }
            if (meta && meta.cloudSaved === false && meta.cloudError) {
              setSyncNotice(meta.cloudError);
            } else if (meta?.cloudSaved) {
              setSyncNotice(null);
            }
            if (page !== 1) {
              setPage(1);
            } else {
              loadOpbRecords(true);
            }
          }}
        />
      )}

      {/* Independent OPB Edit Modal */}
      {canMutate && editingRecord && (
        <OpbMortgageFormModal
          key={`opb-edit-${editingRecord.id}`}
          initialRecord={editingRecord}
          existingBankBranches={availableBankBranches}
          currentUser={currentUser}
          onClose={() => setEditingRecord(null)}
          onSuccess={(updatedRecord, meta) => {
            if (updatedRecord) {
              setRecords((prev) =>
                prev.map((item) =>
                  String(item.id) === String(updatedRecord.id)
                    ? { ...item, ...updatedRecord }
                    : item
                )
              );
              setSelectedRecordForView((prev) =>
                prev && String(prev.id) === String(updatedRecord.id)
                  ? { ...prev, ...updatedRecord }
                  : prev
              );
              if (updatedRecord.bank_branch_station) {
                setAvailableBankBranches((prev) =>
                  mergeDistinctBankBranches(prev, [updatedRecord.bank_branch_station])
                );
              }
            }
            if (meta && meta.cloudSaved === false && meta.cloudError) {
              setSyncNotice(meta.cloudError);
            } else if (meta?.cloudSaved) {
              setSyncNotice(null);
            }
            loadOpbRecords(true);
          }}
        />
      )}

      {/* OPB File Details Modal (Row Click) */}
      {selectedRecordForView && (() => {
        const viewRec = selectedRecordForView;
        const period = getRecordDerivedPeriod(viewRec);
        const prnParts = splitOpbPrns(viewRec.prn);
        const prnStatus = extractRecordPrnStatus(viewRec);
        const paymentStatus = normalizeOpbPaymentStatus(
          viewRec.status_of_payment,
          Number(viewRec.amount_paid || 0),
          Number(viewRec.grand_total || 0),
          viewRec.date_of_payment || ''
        );
        const paymentStatusColor =
          paymentStatus === 'Paid'
            ? 'font-semibold text-emerald-700 dark:text-emerald-400'
            : paymentStatus === 'Partially Paid'
              ? 'font-semibold text-amber-700 dark:text-amber-400'
              : 'font-semibold text-rose-700 dark:text-rose-400';

        return (
          <div
            className="no-print fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
            onClick={() => setSelectedRecordForView(null)}
          >
            <div
              className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 px-6 py-4 text-white flex items-center justify-between gap-4 shrink-0">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-blue-300">
                    <span className="px-2 py-0.5 rounded bg-blue-500/20 border border-blue-400/30 font-semibold">
                      Opportunity Bank (OPB)
                    </span>
                    <span>·</span>
                    <span>
                      {[period.month_sheet || viewRec.month_sheet, period.record_year || viewRec.record_year]
                        .filter(Boolean)
                        .join(' ') || 'Register'}
                    </span>
                    <span>·</span>
                    <span className="font-mono">
                      PRN: {prnParts.length > 0 ? prnParts.join(' / ') : '-'}
                    </span>
                  </div>
                  <h2 className="text-lg font-bold text-white mt-1 truncate">
                    {viewRec.borrower_name || 'Mortgage File Details'}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedRecordForView(null)}
                  className="text-slate-300 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition shrink-0 cursor-pointer"
                  aria-label="Close details"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 overflow-y-auto space-y-5 text-xs">
                {/* Section 1: Core Particulars & Branches */}
                <div className="bg-slate-50 dark:bg-slate-800/50 p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                  <h3 className="font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider text-[11px]">
                    1. File Particulars &amp; Branch Allocation
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Lending Bank</span>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        Opportunity Bank (OPB)
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Bank Branch Station</span>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {viewRec.bank_branch_station || '-'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">MK Firm Branch (MK Office)</span>
                      <span className="font-semibold text-indigo-700 dark:text-indigo-300">
                        {viewRec.firm_branch_station || viewRec.branch_name || '-'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Date of Instruction</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatDateShort(viewRec.date_of_instruction || viewRec.date_of_receipt)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Reporting Period</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {[period.month_sheet || viewRec.month_sheet, period.record_year || viewRec.record_year]
                          .filter(Boolean)
                          .join(' ') || '-'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">PRN</span>
                      <span className="font-mono tabular-nums font-semibold text-blue-700 dark:text-blue-400 break-words">
                        {prnParts.length > 0 ? prnParts.join(' / ') : '-'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Loan Amount</span>
                      <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                        {formatUgx(viewRec.loan_amount)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Type of mortgage</span>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {viewRec.type_of_mortgage || '-'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Status of Payment</span>
                      <span className={paymentStatusColor}>{paymentStatus}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">PRN Status</span>
                      <span
                        className={
                          prnStatus === 'Verified'
                            ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                            : prnStatus === 'Unverified'
                              ? 'font-semibold text-amber-700 dark:text-amber-400'
                              : 'font-medium text-slate-500 dark:text-slate-400'
                        }
                      >
                        {prnStatus || '-'}
                      </span>
                    </div>
                    <div className="col-span-2 sm:col-span-2">
                      <span className="text-slate-500 dark:text-slate-400 block">Property Description</span>
                      <span className="font-medium text-slate-900 dark:text-slate-100 whitespace-normal break-words">
                        {viewRec.property_description || '-'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Section 2: Disbursements, Legal Fees & Payment Breakdown */}
                <div className="bg-slate-50 dark:bg-slate-800/50 p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                  <h3 className="font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider text-[11px]">
                    2. Statutory Disbursements, Legal Fees &amp; Payment Breakdown
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Stamp Duty</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatUgx(viewRec.stamp_duty)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Extra Copies</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatUgx(viewRec.extra_copies)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Registration Fee</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatUgx(viewRec.registration_fee)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Other Fees</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatUgx(viewRec.other_fees)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Bank Charges</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatUgx(viewRec.bank_charges)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Transport</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatUgx(viewRec.transport)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Total Disbursements</span>
                      <span className="font-mono tabular-nums font-bold text-amber-700 dark:text-amber-400">
                        {formatUgx(viewRec.total_disbursements)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Legal Fees</span>
                      <span className="font-mono tabular-nums font-bold text-indigo-700 dark:text-indigo-400">
                        {formatUgx(viewRec.legal_fees)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">VAT (18%)</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatUgx(viewRec.vat_18)}
                      </span>
                    </div>
                    <div className="col-span-2 sm:col-span-4 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div className="bg-blue-900 text-white px-3 py-2 rounded-lg flex items-center justify-between">
                        <span className="font-semibold text-blue-200">Grand Total</span>
                        <span className="font-mono tabular-nums font-bold text-sm">
                          {formatUgx(viewRec.grand_total)}
                        </span>
                      </div>
                      <div className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 px-3 py-2 rounded-lg flex items-center justify-between">
                        <span className="font-bold text-slate-900 dark:text-white">Amount Paid</span>
                        <span className="font-mono tabular-nums font-bold text-sm text-emerald-700 dark:text-emerald-400">
                          {formatUgx(viewRec.amount_paid)}
                        </span>
                      </div>
                      {(() => {
                        const viewDueBal = computeDueBalance(viewRec.grand_total, viewRec.amount_paid);
                        return (
                          <div
                            className={`px-3 py-2 rounded-lg border flex items-center justify-between ${
                              viewDueBal <= 0
                                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/70'
                                : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/70'
                            }`}
                          >
                            <span className="font-semibold text-slate-700 dark:text-slate-200">Due Bal</span>
                            <span
                              className={`font-mono tabular-nums font-bold text-sm ${
                                viewDueBal <= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {formatDueBalance(viewDueBal)}
                            </span>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </div>

                {/* Payment History Audit Ledger */}
                <PaymentHistoryDetailsSection
                  grandTotal={Number(viewRec.grand_total || 0)}
                  amountPaid={Number(viewRec.amount_paid || 0)}
                  dueBalance={computeDueBalance(viewRec.grand_total, viewRec.amount_paid)}
                  dateOfPayment={viewRec.date_of_payment}
                  paymentHistory={extractRecordPaymentHistory(viewRec)}
                  formatDate={formatDateShort}
                />

                {/* Dedicated Loan / Client File Settlement Card & Audit Log */}
                <MortgageLifecycleDetailsCard
                  record={viewRec}
                  canMarkSettled={canMarkSettled}
                  canReopenSettled={canReopenSettled}
                  onRequestSettle={() =>
                    setSettlementModalState({ mode: 'settle', record: viewRec })
                  }
                  onRequestReopen={() =>
                    setSettlementModalState({ mode: 'reopen', record: viewRec })
                  }
                />

                {/* Section 3: Dates, Assignment & Comments */}
                <div className="bg-slate-50 dark:bg-slate-800/50 p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                  <h3 className="font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider text-[11px]">
                    3. Dates, Assignment &amp; Comments
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Date of Payment</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatDateShort(viewRec.date_of_payment)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Date of Return</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {formatDateShort(viewRec.date_of_return)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Department</span>
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        {viewRec.department || 'Banking & Securities'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Assigned Advocate</span>
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        {viewRec.assigned_lawyer_name || '-'}
                      </span>
                    </div>
                    <div className="col-span-2 sm:col-span-4">
                      <span className="text-slate-500 dark:text-slate-400 block">Comments / Remarks</span>
                      <span className="font-medium text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words">
                        {viewRec.comments || '-'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="px-6 py-4 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div>
                  {!canMutate && (
                    <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/70 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                      View-Only Access
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canMutate && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedRecordForView(null);
                          setEditingRecord(viewRec);
                        }}
                        className="px-3.5 py-2 bg-[#0070F2] hover:bg-[#0057D2] text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit Record</span>
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === viewRec.id}
                        onClick={() => handleDelete(viewRec)}
                        className="px-3.5 py-2 border border-rose-200 dark:border-rose-800/70 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-45"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedRecordForView(null)}
                    className="px-4 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-semibold transition cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Independent OPB Excel Import Modal */}
      {canMutate && isImportOpen && (
        <OpbImportExcelModal
          initialFile={selectedImportFile}
          existingBankBranches={availableBankBranches}
          currentUser={effectiveUser}
          userPermissions={userPermissions}
          onClose={() => {
            setIsImportOpen(false);
            setSelectedImportFile(null);
          }}
          onSuccess={(meta) => {
            if (meta && meta.cloudSaved === false && meta.cloudError) {
              setSyncNotice(meta.cloudError);
            } else if (meta?.cloudSaved) {
              setSyncNotice(null);
            }
            if (page !== 1) {
              setPage(1);
            } else {
              loadOpbRecords(true);
            }
          }}
        />
      )}

      {/* Dedicated Mark as Settled / Reopen Modal */}
      <MortgageSettlementModal
        isOpen={Boolean(settlementModalState)}
        mode={settlementModalState?.mode || 'settle'}
        bankLabel="Opportunity Bank (OPB)"
        record={settlementModalState?.record || null}
        actorName={effectiveUser?.name || effectiveUser?.email || 'Current User'}
        onClose={() => setSettlementModalState(null)}
        onConfirm={handleConfirmLifecycle}
      />
    </div>

    {isReportOpen && (
      <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto print:static print:bg-white print:p-0 print:block print:overflow-visible">
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden print:shadow-none print:border-none print:max-w-none print:max-h-none print:overflow-visible">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4 bg-slate-50 dark:bg-slate-900 print:bg-white">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                MK Advocates · Mortgage Register Report
              </p>
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                Opportunity Bank (OPB) Report
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                {formatActivePeriodSummary({
                  month: filterMonth,
                  year: filterYear,
                  dateFrom,
                  dateTo,
                  mkOffice: filterMkOffice,
                  bankBranch: filterBankBranch,
                  prnStatus: filterPaymentStatusPrn,
                  search: debouncedSearch || searchQuery.trim(),
                })}
                {!filterMkOffice && activeBranchId !== 'all' && activeBranchName
                  ? ` · Branch: ${activeBranchName}`
                  : ''}
                {` · Generated: ${new Date().toLocaleDateString()}`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsReportOpen(false)}
              className="no-print text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1.5 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800 transition cursor-pointer"
              aria-label="Close report"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-6 space-y-5 overflow-y-auto flex-1 print:overflow-visible">
            <div className="no-print flex flex-wrap items-center justify-between gap-2 pb-1">
              <div className="inline-flex items-center rounded-lg bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700 gap-1 text-xs">
                {(['all', 'active', 'settled'] as MortgageLifecycleFilter[]).map((scope) => (
                  <button
                    key={scope}
                    type="button"
                    onClick={() => setReportLifecycleScope(scope)}
                    className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
                      reportLifecycleScope === scope
                        ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-blue-300 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {scope === 'all'
                      ? `All (${reportLifecycleCounts.all})`
                      : scope === 'active'
                        ? `Active (${reportLifecycleCounts.active})`
                        : `Settled (${reportLifecycleCounts.settled})`}
                  </button>
                ))}
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Includes settled mortgages by default
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                  Matching Records
                </span>
                <span className="text-sm font-bold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                  {displayedReportRecords.length.toLocaleString()}
                </span>
              </div>
              {canViewPortfolioValue && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                    Total Loan Value
                  </span>
                  <span className="text-sm font-bold text-blue-700 dark:text-blue-400 font-mono tabular-nums">
                    {`UGX ${reportSummary.loan.toLocaleString()}`}
                  </span>
                </div>
              )}
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                  Disbursements
                </span>
                <span className="text-sm font-bold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                  {`UGX ${reportSummary.disbursements.toLocaleString()}`}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                  Legal Fees
                </span>
                <span className="text-sm font-bold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                  {`UGX ${reportSummary.legalFees.toLocaleString()}`}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                  Grand Total
                </span>
                <span className="text-sm font-bold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                  {`UGX ${reportSummary.grandTotal.toLocaleString()}`}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border-2 border-emerald-200 dark:border-emerald-800/70">
                <span className="text-[11px] font-bold text-emerald-900 dark:text-emerald-200 block">
                  Amount Paid
                </span>
                <span className="text-sm font-bold text-emerald-700 dark:text-emerald-400 font-mono tabular-nums">
                  {`UGX ${reportSummary.amountPaid.toLocaleString()}`}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70">
                <span className="text-[11px] font-bold text-amber-900 dark:text-amber-200 block">
                  Due Bal
                </span>
                <span
                  className={`text-sm font-bold font-mono tabular-nums ${
                    reportSummary.dueBalance <= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {formatDueBalance(reportSummary.dueBalance)}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                  Payment Status
                </span>
                <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 font-mono tabular-nums">
                  {`${reportSummary.paidCount}P · ${reportSummary.partialCount}PP · ${reportSummary.unpaidCount}U`}
                </span>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl print:overflow-visible">
              <table className="w-full text-left text-[11px] border-collapse">
                <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                  <tr>
                    <th className="py-2.5 px-3 font-semibold text-left">Date</th>
                    <th className="py-2.5 px-3 font-semibold text-left">Period</th>
                    <th className="py-2.5 px-3 font-semibold text-left">PRN</th>
                    <th className="py-2.5 px-3 font-semibold text-left">Borrower &amp; Description</th>
                    <th className="py-2.5 px-3 font-semibold text-left">Type of mortgage</th>
                    <th className="py-2.5 px-3 font-semibold text-right tabular-nums">Loan Amount</th>
                    <th className="py-2.5 px-3 font-semibold text-right tabular-nums">Grand Total</th>
                    <th className="py-2.5 px-3 font-bold text-right tabular-nums text-emerald-800 dark:text-emerald-300">Amount Paid</th>
                    <th className="py-2.5 px-3 font-semibold text-right tabular-nums text-amber-800 dark:text-amber-300">Due Bal</th>
                    <th className="py-2.5 px-3 font-semibold text-left">Status of Payment</th>
                    <th className="py-2.5 px-3 font-semibold text-left">Lifecycle</th>
                    <th className="py-2.5 px-3 font-semibold text-left">PRN Status</th>
                    <th className="py-2.5 px-3 font-semibold text-left">Comments / Remarks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-800 dark:text-slate-200">
                  {displayedReportRecords.map((rec) => {
                    const period = getRecordDerivedPeriod(rec);
                    const prnParts = splitOpbPrns(rec.prn);
                    const paymentStatus = normalizeOpbPaymentStatus(
                      rec.status_of_payment,
                      Number(rec.amount_paid || 0),
                      Number(rec.grand_total || 0),
                      rec.date_of_payment || ''
                    );
                    const dueBal = computeDueBalance(rec.grand_total, rec.amount_paid);
                    const lifecycle = extractMortgageLifecycleState(rec);
                    const isSettled = lifecycle.file_lifecycle_status === 'settled';
                    return (
                      <tr key={`rep-opb-${rec.id}`}>
                        <td className="py-2 px-3 align-top font-mono tabular-nums whitespace-nowrap">
                          {formatDateShort(rec.date_of_instruction || rec.date_of_receipt)}
                        </td>
                        <td className="py-2 px-3 align-top font-mono tabular-nums whitespace-nowrap">
                          {[period.month_sheet || rec.month_sheet, period.record_year || rec.record_year]
                            .filter(Boolean)
                            .join(' ') || '-'}
                        </td>
                        <td className="py-2 px-3 align-top font-mono tabular-nums whitespace-normal break-words max-w-[160px]">
                          {prnParts.length > 0 ? prnParts.join(' / ') : '-'}
                        </td>
                        <td className="py-2 px-3 align-top whitespace-normal break-words max-w-[230px]">
                          <div className="font-semibold">{rec.borrower_name || '-'}</div>
                          {rec.property_description && (
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              {rec.property_description}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3 align-top whitespace-normal break-words max-w-[140px]">
                          {rec.type_of_mortgage || '-'}
                        </td>
                        <td className="py-2 px-3 align-top text-right font-mono tabular-nums whitespace-nowrap">
                          {formatUgx(rec.loan_amount)}
                        </td>
                        <td className="py-2 px-3 align-top text-right font-mono tabular-nums whitespace-nowrap">
                          {formatUgx(rec.grand_total)}
                        </td>
                        <td className="py-2 px-3 align-top text-right font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          {formatUgx(rec.amount_paid)}
                        </td>
                        <td className="py-2 px-3 align-top text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                          {dueBal <= 0 ? (
                            <span className="font-bold text-emerald-600 dark:text-emerald-400">Nil</span>
                          ) : (
                            <span className="text-amber-700 dark:text-amber-300">{formatDueBalance(dueBal)}</span>
                          )}
                        </td>
                        <td className="py-2 px-3 align-top whitespace-normal">
                          {paymentStatus}
                        </td>
                        <td className="py-2 px-3 align-top whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              isSettled
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-sky-700 dark:text-sky-400'
                            }`}
                          >
                            {isSettled ? 'Settled' : 'Active'}
                          </span>
                          {isSettled && lifecycle.settled_date && (
                            <div className="text-[10px] font-mono text-slate-500">
                              {lifecycle.settled_date}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3 align-top whitespace-normal">
                          {extractRecordPrnStatus(rec) || '-'}
                        </td>
                        <td className="py-2 px-3 align-top whitespace-pre-wrap break-words max-w-[200px] italic text-blue-600 dark:text-blue-400">
                          {rec.comments || '-'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="no-print px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex flex-wrap items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={handleExportReportCsv}
              className="px-3.5 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              onClick={() => handleExportExcel(displayedReportRecords)}
              disabled={exporting}
              className="px-3.5 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Excel</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-4 py-2 bg-[#0070F2] hover:bg-[#0057D2] text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Report</span>
            </button>
            <button
              type="button"
              onClick={() => setIsReportOpen(false)}
              className="px-3.5 py-2 border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg text-xs font-medium transition cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
};

export default OpbWorkspace;
