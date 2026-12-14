import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  FileSpreadsheet,
  AlertTriangle,
  X,
  Edit3,
  Trash2,
  Loader2,
  Database,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  OpbMortgageService,
  OpbMortgageRecord,
  OPB_BANK_NAME,
  OPB_MORTGAGES_COLLECTION,
} from '../../../services/opbMortgageService';
import { MONTHS } from '../../../services/mortgageService';
import {
  getEffectiveUser,
  isUserAdmin,
  canUserImportMortgages,
  canUserModifyMortgage,
} from '../../../lib/supabase';
import { canViewTotalPortfolioValue } from '../../../utils/permissions';
import { useApp } from '../../../context/AppContext';
import { showCleanMessage } from '../../../utils/notification';
import { BlankBankMortgageForm } from '../banks/BlankBankMortgageForm';
import { ImportMortgagesModal } from '../ImportMortgagesModal';
import { hasBankFormFields } from '../banks/bankFormSchemas';

export interface OpbWorkspaceProps {
  currentUser?: any;
  onBack: () => void;
  externalAction?: 'workspace' | 'add' | 'import';
  externalActionNonce?: number;
}

export const OpbWorkspace: React.FC<OpbWorkspaceProps> = ({
  currentUser,
  onBack,
  externalAction,
  externalActionNonce,
}) => {
  const { userPermissions, selectedBranchFilter, branches } = useApp();
  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const isGlobalAdmin = isUserAdmin(effectiveUser);
  const canImportMortgages = canUserImportMortgages(effectiveUser, userPermissions);
  const canViewPortfolioValue = canViewTotalPortfolioValue(effectiveUser);
  const hasConfiguredFields = hasBankFormFields(OPB_BANK_NAME);

  const activeBranchId = userPermissions?.canViewAllBranches
    ? selectedBranchFilter || 'all'
    : effectiveUser?.branchId || 'all';
  const activeBranchName =
    branches?.find((b) => b.id === activeBranchId)?.name || effectiveUser?.branchName;

  const [records, setRecords] = useState<OpbMortgageRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(25);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [totalPortfolioLoan, setTotalPortfolioLoan] = useState<number>(0);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [isAddOpen, setIsAddOpen] = useState<boolean>(false);
  const [editingRecord, setEditingRecord] = useState<OpbMortgageRecord | null>(null);
  const [isImportOpen, setIsImportOpen] = useState<boolean>(false);
  const [selectedImportFile, setSelectedImportFile] = useState<File | null>(null);
  const excelFileInputRef = useRef<HTMLInputElement | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    setPage(1);
  }, [pageSize, activeBranchId]);

  const loadOpbRecords = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      try {
        const res = await OpbMortgageService.fetchOpbMortgagesPage(effectiveUser, {
          page,
          pageSize,
          branchId: activeBranchId,
          branchName: activeBranchName,
          forceRefresh,
        });
        setRecords(res.data);
        setTotalCount(res.count);
        setTotalPortfolioLoan(res.totalLoan);
      } catch (err: any) {
        console.warn('[OpbWorkspace] Notice loading opb_mortgages:', err?.message || err);
      } finally {
        setLoading(false);
      }
    },
    [effectiveUser, page, pageSize, activeBranchId, activeBranchName]
  );

  useEffect(() => {
    loadOpbRecords(false);
  }, [loadOpbRecords]);

  useEffect(() => {
    if (!externalActionNonce) return;
    if (externalAction === 'add') {
      setIsImportOpen(false);
      setIsAddOpen(true);
    } else if (externalAction === 'import') {
      if (canImportMortgages) {
        setIsAddOpen(false);
        setIsImportOpen(true);
      } else {
        setIsImportOpen(false);
        showCleanMessage(
          'Access Denied: Bulk mortgage import requires a Super Admin role or explicit Mortgage Import permission.',
          'warning'
        );
      }
    } else if (externalAction === 'workspace') {
      setIsAddOpen(false);
      setIsImportOpen(false);
    }
  }, [externalAction, externalActionNonce, canImportMortgages]);

  const totalPortfolioValue = totalPortfolioLoan;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const startIndex = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIndex = Math.min(page * pageSize, totalCount);

  const handleDelete = async (record: OpbMortgageRecord) => {
    if (!canUserModifyMortgage(effectiveUser, record)) {
      const assigned =
        effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch';
      showCleanMessage(
        `View-Only Access: You can only delete Opportunity Bank records belonging to your assigned branch (${assigned}).`,
        'warning'
      );
      return;
    }
    setDeletingId(record.id);
    try {
      const ok = await OpbMortgageService.deleteOpbMortgage(record.id, effectiveUser, record);
      if (ok) {
        setRecords((prev) => prev.filter((item) => String(item.id) !== String(record.id)));
        setTotalCount((prev) => Math.max(0, prev - 1));
        showCleanMessage('Opportunity Bank record removed.', 'success');
        if (records.length <= 1 && page > 1) {
          setPage((p) => Math.max(1, p - 1));
        } else {
          loadOpbRecords(true);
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
                Opportunity Bank (OPB)
              </h1>
              <span className="text-xs text-[#0070F2] dark:text-[#4DB1FF] font-semibold whitespace-nowrap tabular-nums">
                · {totalCount.toLocaleString()} {totalCount === 1 ? 'Record' : 'Records'}
              </span>
            </div>
            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
              Independent OPB Mortgage Module ·{' '}
              {isGlobalAdmin
                ? 'Unrestricted Firm-Wide Custody'
                : `Station: ${effectiveUser?.branchName || currentUser?.branchName || 'All Branch Stations'}`}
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
            </>
          )}

          <button
            type="button"
            onClick={() => setIsAddOpen(true)}
            className="px-4 py-2 bg-[#0070F2] hover:bg-[#0057D2] active:bg-[#0040B0] text-white rounded-md text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap cursor-pointer"
          >
            <span>+</span>
            <span>Add Mortgage File</span>
          </button>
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

      {/* Independent Blank OPB Structure / Existing Records Container */}
      <div className="bg-white dark:bg-[#1D232A] rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden w-full min-w-0">
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center text-slate-500 dark:text-slate-400 gap-2 text-xs">
            <Loader2 className="w-5 h-5 animate-spin text-[#0070F2]" />
            <span>Loading Opportunity Bank register...</span>
          </div>
        ) : records.length === 0 ? (
          <div className="py-16 px-6 text-center space-y-2.5">
            <div className="w-11 h-11 mx-auto rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400">
              <Database className="w-5 h-5" />
            </div>
            <h2 className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
              {hasConfiguredFields
                ? 'No Opportunity Bank Records Yet'
                : 'Opportunity Bank Structure Ready'}
            </h2>
            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] max-w-lg mx-auto leading-relaxed">
              {hasConfiguredFields
                ? 'Add an Opportunity Bank mortgage record or import an Excel sheet to populate this register.'
                : `Opportunity Bank now runs independently on its own dedicated collection (${OPB_MORTGAGES_COLLECTION}) with a blank structure ready for OPB-specific fields and columns.`}
            </p>
          </div>
        ) : (
          <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#F5F6F7] dark:bg-[#171C22] border-b border-[#D9DFE6] dark:border-[#2E3742] text-[#556B82] dark:text-[#8A9DB2] uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="py-3 px-4 font-semibold">Record ID</th>
                  <th className="py-3 px-4 font-semibold">Branch</th>
                  <th className="py-3 px-4 font-semibold">Period</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EBEEF2] dark:divide-[#2E3742]">
                {records.map((rec) => (
                  <tr
                    key={rec.id}
                    className="hover:bg-[#F5F6F7]/70 dark:hover:bg-[#24394E]/25 transition-colors"
                  >
                    <td className="py-3 px-4 font-mono tabular-nums text-[#1D2D3E] dark:text-[#EAECEE]">
                      {rec.id}
                    </td>
                    <td className="py-3 px-4 text-[#1D2D3E] dark:text-[#EAECEE]">
                      {rec.branch_name || '-'}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-[#556B82] dark:text-[#8A9DB2]">
                      {[rec.month_sheet, rec.record_year].filter(Boolean).join(' ') || '-'}
                    </td>
                    <td className="py-3 px-4 text-[#1D2D3E] dark:text-[#EAECEE]">
                      {rec.status || '-'}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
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
                  </tr>
                ))}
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

      {/* Add OPB Mortgage Modal (Blank Form Structure) */}
      {isAddOpen && (
        <BlankBankMortgageForm
          key="opb-add"
          bankName={OPB_BANK_NAME}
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
              loadOpbRecords(true);
            }
          }}
        />
      )}

      {/* Edit OPB Mortgage Modal (Blank Form Structure) */}
      {editingRecord && (
        <BlankBankMortgageForm
          key={`opb-edit-${editingRecord.id}`}
          bankName={OPB_BANK_NAME}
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
            loadOpbRecords(true);
          }}
        />
      )}

      {/* Independent OPB Excel Import Modal */}
      {canImportMortgages && isImportOpen && (
        <ImportMortgagesModal
          defaultBank={OPB_BANK_NAME}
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
              loadOpbRecords(true);
            }
          }}
        />
      )}
    </div>
  );
};

export default OpbWorkspace;
