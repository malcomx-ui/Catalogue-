import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  FileSpreadsheet,
  AlertTriangle,
  X,
  Edit3,
  Trash2,
  Loader2,
  Database,
  Search,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  FtbMortgageService,
  FtbMortgageRecord,
  FTB_MORTGAGES_COLLECTION,
  splitFtbPrns,
} from '../../../services/ftbMortgageService';
import { MONTHS } from '../banks/bankConfigs';
import {
  getEffectiveUser,
  canModifyFtbOrOpbMortgages,
} from '../../../lib/supabase';
import { canViewTotalPortfolioValue } from '../../../utils/permissions';
import { useApp } from '../../../context/AppContext';
import { showCleanMessage } from '../../../utils/notification';
import { FtbMortgageFormModal } from './FtbMortgageFormModal';
import { FtbImportExcelModal } from './FtbImportExcelModal';

export interface FtbWorkspaceProps {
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

export const FtbWorkspace: React.FC<FtbWorkspaceProps> = ({
  currentUser,
  onBack,
  externalAction,
  externalActionNonce,
}) => {
  const { userPermissions, selectedBranchFilter, branches } = useApp();
  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const canMutate = canModifyFtbOrOpbMortgages(effectiveUser);
  const canViewPortfolioValue = canViewTotalPortfolioValue(effectiveUser);

  const activeBranchId = userPermissions?.canViewAllBranches
    ? selectedBranchFilter || 'all'
    : effectiveUser?.branchId || 'all';
  const activeBranchName =
    branches?.find((b) => b.id === activeBranchId)?.name || effectiveUser?.branchName;

  const [records, setRecords] = useState<FtbMortgageRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(25);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [totalPortfolioLoan, setTotalPortfolioLoan] = useState<number>(0);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [isAddOpen, setIsAddOpen] = useState<boolean>(false);
  const [editingRecord, setEditingRecord] = useState<FtbMortgageRecord | null>(null);
  const [isImportOpen, setIsImportOpen] = useState<boolean>(false);
  const [selectedImportFile, setSelectedImportFile] = useState<File | null>(null);
  const excelFileInputRef = useRef<HTMLInputElement | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, pageSize, activeBranchId]);

  const loadFtbRecords = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      try {
        const res = await FtbMortgageService.fetchFtbMortgagesPage(effectiveUser, {
          page,
          pageSize,
          search: debouncedSearch,
          branchId: activeBranchId,
          branchName: activeBranchName,
          forceRefresh,
        });
        setRecords(res.data);
        setTotalCount(res.count);
        setTotalPortfolioLoan(res.totalLoan);
      } catch (err: any) {
        console.warn('[FtbWorkspace] Notice loading ftb_mortgages:', err?.message || err);
      } finally {
        setLoading(false);
      }
    },
    [effectiveUser, page, pageSize, debouncedSearch, activeBranchId, activeBranchName]
  );

  useEffect(() => {
    loadFtbRecords(false);
  }, [loadFtbRecords]);

  useEffect(() => {
    if (!externalActionNonce) return;
    if (externalAction === 'add') {
      setIsImportOpen(false);
      if (canMutate) {
        setIsAddOpen(true);
      } else {
        setIsAddOpen(false);
        showCleanMessage(
          'View-Only Access: Only Esther Jean is authorized to add or modify Finance Trust Bank records.',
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
          'View-Only Access: Only Esther Jean is authorized to import Finance Trust Bank records.',
          'warning'
        );
      }
    } else if (externalAction === 'workspace') {
      setIsAddOpen(false);
      setIsImportOpen(false);
    }
  }, [externalAction, externalActionNonce, canMutate]);

  const filteredRecords = records;
  const totalPortfolioValue = totalPortfolioLoan;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const startIndex = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIndex = Math.min(page * pageSize, totalCount);

  const handleDelete = async (record: FtbMortgageRecord) => {
    if (!canModifyFtbOrOpbMortgages(effectiveUser)) {
      showCleanMessage(
        'View-Only Access: Only Esther Jean is authorized to delete Finance Trust Bank records.',
        'warning'
      );
      return;
    }
    setDeletingId(record.id);
    try {
      const ok = await FtbMortgageService.deleteFtbMortgage(record.id, effectiveUser, record);
      if (ok) {
        setRecords((prev) => prev.filter((item) => String(item.id) !== String(record.id)));
        setTotalCount((prev) => Math.max(0, prev - 1));
        showCleanMessage('Finance Trust record removed.', 'success');
        if (records.length <= 1 && page > 1) {
          setPage((p) => Math.max(1, p - 1));
        } else {
          loadFtbRecords(true);
        }
      }
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-5 w-full min-w-0">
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
                Finance Trust Bank (FTB)
              </h1>
              <span className="text-xs text-[#0070F2] dark:text-[#4DB1FF] font-semibold whitespace-nowrap tabular-nums">
                · {totalCount.toLocaleString()} {totalCount === 1 ? 'Record' : 'Records'}
              </span>
              {!canMutate && (
                <span className="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/70 text-[11px] font-semibold text-amber-800 dark:text-amber-300 whitespace-nowrap">
                  View-Only Access
                </span>
              )}
            </div>
            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
              Independent FTB Mortgage Module ·{' '}
              {canMutate
                ? 'Full Edit & Custody Access (Esther Jean)'
                : 'View-Only Mode (Creates, edits & deletes restricted to Esther Jean)'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full lg:w-auto lg:justify-end">
          {canViewPortfolioValue && (
            <div className="text-left sm:text-right sm:border-r sm:border-[#E5E8EC] dark:sm:border-[#2E3742] sm:pr-4 mr-auto lg:mr-0">
              <span className="text-xs text-[#556B82] dark:text-[#8A9DB2] block">
                Total Portfolio Value
              </span>
              <span className="text-sm font-bold text-[#0070F2] dark:text-[#4DB1FF] font-mono tabular-nums whitespace-nowrap">
                {totalPortfolioValue > 0
                  ? `UGX ${(totalPortfolioValue / 1e9).toFixed(2)}B`
                  : 'UGX 0'}
              </span>
            </div>
          )}

          {canMutate && (
            <>
              <input
                ref={excelFileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                className="sr-only"
                aria-label="Import Finance Trust Bank Excel file"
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

      {/* Search Bar */}
      {(totalCount > 0 || records.length > 0 || searchQuery.trim().length > 0) && (
        <div className="bg-white dark:bg-[#1D232A] p-3.5 rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] flex items-center gap-2.5">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search Finance Trust register by PRN, Borrower Name, Bank Branch, Property, or Status..."
            className="w-full bg-transparent text-xs text-[#1D2D3E] dark:text-[#EAECEE] placeholder:text-slate-400 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Independent FTB Register Table */}
      <div className="bg-white dark:bg-[#1D232A] rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden w-full min-w-0">
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center text-slate-500 dark:text-slate-400 gap-2 text-xs">
            <Loader2 className="w-5 h-5 animate-spin text-[#0070F2]" />
            <span>Loading Finance Trust Bank register...</span>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="py-16 px-6 text-center space-y-2.5">
            <div className="w-11 h-11 mx-auto rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400">
              <Database className="w-5 h-5" />
            </div>
            <h2 className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
              {records.length === 0
                ? 'No Finance Trust Bank Records Yet'
                : 'No Matching Finance Trust Records'}
            </h2>
            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] max-w-lg mx-auto leading-relaxed">
              {records.length === 0
                ? `Click "+ Add Mortgage File" to create a Finance Trust Bank record in the dedicated ${FTB_MORTGAGES_COLLECTION} register.`
                : 'Try adjusting your search query to locate the Finance Trust record by PRN or borrower name.'}
            </p>
          </div>
        ) : (
          <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse table-auto">
              <thead className="bg-[#F5F6F7] dark:bg-[#171C22] border-b border-[#D9DFE6] dark:border-[#2E3742] text-[#556B82] dark:text-[#8A9DB2] uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="py-3 px-4 font-semibold text-left align-top whitespace-normal">
                    Date of Instruction
                  </th>
                  <th className="py-3 px-4 font-semibold text-left align-top whitespace-normal">
                    PRN
                  </th>
                  <th className="py-3 px-4 font-semibold text-left align-top whitespace-normal">
                    Borrower Name &amp; Description
                  </th>
                  <th className="py-3 px-4 font-semibold text-left align-top whitespace-normal">
                    Bank Branch
                  </th>
                  <th className="py-3 px-4 font-semibold text-left align-top whitespace-normal">
                    MK Firm Branch
                  </th>
                  <th className="py-3 px-4 font-semibold text-right align-top whitespace-nowrap tabular-nums">
                    Loan Amount
                  </th>
                  <th className="py-3 px-4 font-semibold text-left align-top whitespace-normal">
                    Period
                  </th>
                  <th className="py-3 px-4 font-semibold text-left align-top whitespace-normal">
                    Status
                  </th>
                  {canMutate && (
                    <th className="py-3 px-4 font-semibold text-right align-top whitespace-nowrap">
                      Actions
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EBEEF2] dark:divide-[#2E3742]">
                {filteredRecords.map((rec) => {
                  const rawInstructionDate = String(
                    rec.date_of_instruction || rec.date_of_receipt || ''
                  ).trim();
                  const formattedInstructionDate = /^\d{4}-\d{2}-\d{2}/.test(rawInstructionDate)
                    ? rawInstructionDate.slice(0, 10)
                    : rawInstructionDate;

                  const prnParts = splitFtbPrns(rec.prn);

                  return (
                    <tr
                      key={rec.id}
                      className="hover:bg-[#F5F6F7]/70 dark:hover:bg-[#24394E]/25 transition-colors"
                    >
                      <td className="py-3 px-4 text-left align-top font-mono tabular-nums text-[#556B82] dark:text-[#8A9DB2] whitespace-normal break-words min-w-[108px] max-w-[140px]">
                        {formattedInstructionDate || '-'}
                      </td>
                      <td className="py-3 px-4 text-left align-top font-mono tabular-nums font-semibold text-[#0070F2] dark:text-[#4DB1FF] whitespace-normal break-words min-w-[130px] max-w-[190px]">
                        {prnParts.length > 0 ? (
                          <div className="flex flex-col items-start gap-0.5">
                            {prnParts.map((part, prnIdx) => (
                              <span key={`${rec.id}-prn-${prnIdx}`} className="break-words leading-snug">
                                {part}
                              </span>
                            ))}
                          </div>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className="py-3 px-4 text-left align-top whitespace-normal break-words min-w-[200px] max-w-[300px]">
                        <div className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE] leading-snug break-words">
                          {rec.borrower_name || '-'}
                        </div>
                        {rec.property_description && (
                          <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-1 leading-snug whitespace-normal break-words">
                            {rec.property_description}
                          </div>
                        )}
                        {rec.comments && (
                          <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-1 italic leading-snug whitespace-normal break-words">
                            Note: {rec.comments}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-left align-top text-[#1D2D3E] dark:text-[#EAECEE] whitespace-normal break-words min-w-[130px] max-w-[180px]">
                        {rec.bank_branch_station || '-'}
                      </td>
                      <td className="py-3 px-4 text-left align-top text-[#556B82] dark:text-[#8A9DB2] whitespace-normal break-words min-w-[130px] max-w-[180px]">
                        {rec.firm_branch_station || rec.branch_name || '-'}
                      </td>
                      <td className="py-3 px-4 text-right align-top font-mono tabular-nums font-semibold text-[#1D2D3E] dark:text-[#EAECEE] whitespace-nowrap">
                        {formatUgx(rec.loan_amount)}
                      </td>
                      <td className="py-3 px-4 text-left align-top font-mono tabular-nums text-[#556B82] dark:text-[#8A9DB2] whitespace-normal break-words min-w-[96px]">
                        {[rec.month_sheet, rec.record_year].filter(Boolean).join(' ') || '-'}
                      </td>
                      <td className="py-3 px-4 text-left align-top text-[#1D2D3E] dark:text-[#EAECEE] whitespace-normal break-words min-w-[110px] max-w-[150px]">
                        {rec.status || 'Active'}
                      </td>
                      {canMutate && (
                        <td className="py-3 px-4 text-right align-top whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingRecord(rec)}
                              className="p-1.5 rounded-md border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 transition cursor-pointer"
                              title="Edit record"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={deletingId === rec.id}
                              onClick={() => handleDelete(rec)}
                              className="p-1.5 rounded-md border border-rose-200 dark:border-rose-800/70 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer disabled:opacity-45"
                              title="Delete record"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="px-4 sm:px-5 py-3 border-t border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/70 dark:bg-[#171C22] flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3 text-[#556B82] dark:text-[#8A9DB2]">
              <span className="font-mono tabular-nums">
                Showing <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">{startIndex}–{endIndex}</strong> of{' '}
                <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">{totalCount.toLocaleString()}</strong> records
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

      {/* Independent FTB Create Modal */}
      {canMutate && isAddOpen && (
        <FtbMortgageFormModal
          key="ftb-add"
          defaultMonth={MONTHS[new Date().getMonth()]}
          currentUser={currentUser}
          onClose={() => setIsAddOpen(false)}
          onSuccess={(savedRecord, meta) => {
            if (savedRecord) {
              setRecords((prev) => {
                const exists = prev.some((item) => String(item.id) === String(savedRecord.id));
                return exists ? prev : [savedRecord, ...prev];
              });
            }
            if (meta && meta.cloudSaved === false && meta.cloudError) {
              setSyncNotice(meta.cloudError);
            } else if (meta?.cloudSaved) {
              setSyncNotice(null);
            }
            if (page !== 1) {
              setPage(1);
            } else {
              loadFtbRecords(true);
            }
          }}
        />
      )}

      {/* Independent FTB Edit Modal */}
      {canMutate && editingRecord && (
        <FtbMortgageFormModal
          key={`ftb-edit-${editingRecord.id}`}
          initialRecord={editingRecord}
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
            }
            if (meta && meta.cloudSaved === false && meta.cloudError) {
              setSyncNotice(meta.cloudError);
            } else if (meta?.cloudSaved) {
              setSyncNotice(null);
            }
            loadFtbRecords(true);
          }}
        />
      )}

      {/* Independent FTB Excel Import Modal */}
      {canMutate && isImportOpen && (
        <FtbImportExcelModal
          defaultMonth={MONTHS[new Date().getMonth()]}
          defaultYear={new Date().getFullYear()}
          initialFile={selectedImportFile}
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
              loadFtbRecords(true);
            }
          }}
        />
      )}
    </div>
  );
};

export default FtbWorkspace;
