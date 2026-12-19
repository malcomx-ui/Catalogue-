import React, { useState, useEffect, useRef } from 'react';
import { FileSpreadsheet, AlertTriangle, X, Plus } from 'lucide-react';
import { MortgageService, BankSummary, DEFAULT_BANKS, MONTHS } from '../services/mortgageService';
import { ImportMortgagesModal } from '../components/ImportMortgagesModal';
import { AddMortgageModal } from '../components/AddMortgageModal';
import {
  hasIndependentModule,
  getDefaultMortgageBankForUser,
} from '../components/mortgages/banks/bankConfigs';
import { useApp, MortgageViewAction } from '../context/AppContext';
import {
  getEffectiveUser,
  canUserImportMortgages,
  isStrictSuperAdmin,
  hasBuiltInMortgageViewAccess,
  isBranchScopedMortgageViewer,
  resolveBranchMeta,
} from '../lib/supabase';
import {
  MortgageAccessService,
  MORTGAGE_ACCESS_UPDATED_EVENT,
  hasEffectiveMortgageBankAccess,
} from '../services/mortgageAccessService';
import { canViewTotalPortfolioValue } from '../utils/permissions';
import { showCleanMessage } from '../utils/notification';

export const BankHubPage: React.FC<{
  onSelectBank: (bankName: string) => void;
  externalAction?: MortgageViewAction;
  externalActionNonce?: number;
}> = ({ onSelectBank, externalAction, externalActionNonce }) => {
  const { currentUser, userPermissions, selectedBranchFilter, branches } = useApp();
  const effectiveUser = getEffectiveUser(currentUser);
  const canSeeRestrictedBanks = isStrictSuperAdmin(effectiveUser);
  const isBranchScopedViewer = isBranchScopedMortgageViewer(effectiveUser);
  const assignedBranchMeta = resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName);
  const canViewPortfolioValue = canViewTotalPortfolioValue(effectiveUser);
  const canBulkImportMortgages = !isBranchScopedViewer && canUserImportMortgages(effectiveUser, userPermissions);
  const canCreateMortgage = !isBranchScopedViewer;
  const defaultBankForUser = getDefaultMortgageBankForUser(effectiveUser);
  const [banksSummary, setBanksSummary] = useState<BankSummary[]>(() =>
    DEFAULT_BANKS.filter((b) => hasEffectiveMortgageBankAccess(effectiveUser, b)).map((bank_name) => ({
      bank_name,
      file_count: 0,
      total_loan: 0,
    }))
  );
  const [loading, setLoading] = useState(true);
  const [selectedYear, setSelectedYear] = useState<number>(() => new Date().getFullYear());
  const [selectedMonth, setSelectedMonth] = useState<string>(() => MONTHS[new Date().getMonth()]);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [selectedImportFile, setSelectedImportFile] = useState<File | null>(null);
  const excelFileInputRef = useRef<HTMLInputElement | null>(null);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [cloudRlsNotice, setCloudRlsNotice] = useState<string | null>(null);

  const [hasMortgageViewAccess, setHasMortgageViewAccess] = useState<boolean>(() =>
    hasBuiltInMortgageViewAccess(effectiveUser)
  );
  const [grantedBanksKey, setGrantedBanksKey] = useState<string>('');

  useEffect(() => {
    let active = true;
    const builtIn = hasBuiltInMortgageViewAccess(effectiveUser);
    setHasMortgageViewAccess(builtIn);
    if (builtIn) setGrantedBanksKey('built-in');
    if (!builtIn && effectiveUser) {
      void MortgageAccessService.checkMyAccess(effectiveUser).then((res) => {
        if (active) {
          setHasMortgageViewAccess(res.hasViewAccess);
          setGrantedBanksKey((res.approvedBanks || []).join(','));
        }
      });
    }
    const onUpdated = () => {
      if (hasBuiltInMortgageViewAccess(effectiveUser)) {
        if (active) {
          setHasMortgageViewAccess(true);
          setGrantedBanksKey('built-in');
        }
        return;
      }
      void MortgageAccessService.checkMyAccess(effectiveUser, true).then((res) => {
        if (active) {
          setHasMortgageViewAccess(res.hasViewAccess);
          setGrantedBanksKey((res.approvedBanks || []).join(','));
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

  const activeBranchId = isBranchScopedViewer
    ? assignedBranchMeta.id
    : userPermissions?.canViewAllBranches
    ? selectedBranchFilter
    : effectiveUser?.branchId || 'all';
  const activeBranchName = isBranchScopedViewer
    ? assignedBranchMeta.name
    : branches?.find((b) => b.id === activeBranchId)?.name || effectiveUser?.branchName;

  useEffect(() => {
    if (hasMortgageViewAccess) {
      fetchPortfolios(true);
    } else {
      setLoading(false);
    }
  }, [hasMortgageViewAccess, grantedBanksKey, selectedYear, effectiveUser?.id, effectiveUser?.roleId, canSeeRestrictedBanks, activeBranchId]);

  useEffect(() => {
    if (!externalActionNonce || !hasMortgageViewAccess) return;
    if (externalAction === 'add') {
      setIsImportModalOpen(false);
      if (canCreateMortgage) {
        setIsAddModalOpen(true);
      } else {
        setIsAddModalOpen(false);
        showCleanMessage(
          'View-Only Access: Granted access permits viewing records only.',
          'warning'
        );
      }
    } else if (externalAction === 'import') {
      if (canBulkImportMortgages) {
        setIsAddModalOpen(false);
        setIsImportModalOpen(true);
      } else {
        setIsImportModalOpen(false);
        showCleanMessage(
          'Access Denied: Bulk mortgage import requires a Super Admin role or explicit Mortgage Import permission.',
          'warning'
        );
      }
    } else if (externalAction === 'workspace') {
      setIsAddModalOpen(false);
      setIsImportModalOpen(false);
    }
  }, [externalAction, externalActionNonce, canBulkImportMortgages, canCreateMortgage, hasMortgageViewAccess]);

  const fetchPortfolios = async (forceRefresh = false) => {
    if (!hasMortgageViewAccess) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const result = await MortgageService.fetchBankSummaries(selectedYear, currentUser, {
        branchId: activeBranchId,
        branchName: activeBranchName,
        forceRefresh,
      });
      if (result.summaries && result.summaries.length > 0) {
        setBanksSummary(
          result.summaries.filter((b) => hasEffectiveMortgageBankAccess(effectiveUser, b.bank_name))
        );
      } else {
        setBanksSummary([]);
      }
    } catch (err: any) {
      console.warn('[BankHubPage] Notice loading bank summaries:', err?.message || err);
    } finally {
      setLoading(false);
    }
  };

  if (!hasMortgageViewAccess) {
    return null;
  }

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6 w-full h-full min-h-[500px]">
      {/* Header with Title, Month/Year Selector and Excel Import */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#1D2D3E] dark:text-[#EAECEE]">Mortgage Portfolios</h1>
          <p className="text-sm text-[#556B82] dark:text-[#8A9DB2]">
            Select a lending partner to manage branch registers and mortgage files.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {canCreateMortgage && (
            <button
              type="button"
              onClick={() => setIsAddModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0070F2] hover:bg-[#0057D2] text-white rounded-md text-xs font-semibold transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-white" />
              <span>Add New Mortgage</span>
            </button>
          )}

          {canBulkImportMortgages && (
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
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#188918] hover:bg-[#126B12] text-white rounded-md text-xs font-semibold transition cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Import Excel</span>
              </button>
            </>
          )}

          <div className="flex items-center space-x-2 bg-white dark:bg-[#1D232A] p-1.5 rounded-lg border border-[#D9DFE6] dark:border-[#2E3742]">
            <label className="text-xs font-medium text-[#556B82] dark:text-[#8A9DB2] pl-1">Month:</label>
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7] dark:bg-[#171C22] px-2.5 py-1 text-xs font-semibold text-[#0070F2] dark:text-[#4DB1FF] focus:outline-none focus:border-[#0070F2] cursor-pointer"
            >
              {MONTHS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center space-x-2 bg-white dark:bg-[#1D232A] p-1.5 rounded-lg border border-[#D9DFE6] dark:border-[#2E3742]">
            <label className="text-xs font-medium text-[#556B82] dark:text-[#8A9DB2] pl-1">Financial Year:</label>
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7] dark:bg-[#171C22] px-2.5 py-1 text-xs font-semibold text-[#0070F2] dark:text-[#4DB1FF] focus:outline-none focus:border-[#0070F2] cursor-pointer tabular-nums"
            >
              <option value={2026}>2026</option>
              <option value={2027}>2027</option>
              <option value={2028}>2028</option>
            </select>
          </div>
        </div>
      </div>

      {cloudRlsNotice && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 text-xs text-amber-950 shadow-xs">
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

      {loading ? (
        <div className="text-center py-12 text-slate-500 text-sm">Loading bank portfolios for {selectedYear}...</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {banksSummary
            .filter((b) => hasEffectiveMortgageBankAccess(effectiveUser, b.bank_name))
            .map((b) => {
            const hasDedicated = hasIndependentModule(b.bank_name);
            return (
              <div
                key={b.bank_name}
                onClick={() => {
                  if (!hasEffectiveMortgageBankAccess(effectiveUser, b.bank_name)) return;
                  onSelectBank(b.bank_name);
                }}
                className="bg-white dark:bg-slate-900 p-6 rounded-2xl shadow-xs border border-slate-200/80 dark:border-slate-800 hover:border-blue-500 dark:hover:border-blue-500 hover:shadow-md transition-all cursor-pointer flex flex-col justify-between space-y-4 group"
              >
                <div>
                  <span
                    className={`text-xs font-medium px-2.5 py-0.5 rounded-full border transition ${
                      hasDedicated
                        ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200/80 dark:border-indigo-800/80'
                        : 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-200/80 dark:border-blue-800/80 group-hover:bg-blue-100 dark:group-hover:bg-blue-900/60'
                    }`}
                  >
                    {hasDedicated ? 'Dedicated Form & Report' : 'Lending Partner'}
                  </span>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-3 group-hover:text-blue-700 dark:group-hover:text-blue-400 transition">
                    {b.bank_name}
                  </h3>
                </div>
              <div
                className={`border-t border-slate-100 dark:border-slate-800 pt-4 grid ${
                  canViewPortfolioValue ? 'grid-cols-2' : 'grid-cols-1'
                } gap-2`}
              >
                <div>
                  <span className="text-xs text-slate-500 dark:text-slate-400 block">Active Files ({selectedYear})</span>
                  <span className="text-base font-bold text-slate-900 dark:text-slate-100 font-mono tabular-nums">{b.file_count}</span>
                </div>
                {canViewPortfolioValue && (
                  <div>
                    <span className="text-xs text-slate-500 dark:text-slate-400 block">Portfolio Value</span>
                    <span className="text-sm font-bold text-blue-600 dark:text-blue-400 font-mono tabular-nums">
                      {b.total_loan > 0 ? `UGX ${(b.total_loan / 1e9).toFixed(2)}B` : 'UGX 0'}
                    </span>
                  </div>
                )}
              </div>
            </div>
            );
          })}
        </div>
      )}

      {canCreateMortgage && isAddModalOpen && (
        <AddMortgageModal
          bankName={defaultBankForUser}
          allowBankSelection
          defaultMonth={selectedMonth}
          currentUser={currentUser}
          onClose={() => setIsAddModalOpen(false)}
          onSuccess={(_, meta) => {
            if (meta && meta.cloudSaved === false && meta.cloudError) {
              setCloudRlsNotice(meta.cloudError);
            } else if (meta?.cloudSaved) {
              setCloudRlsNotice(null);
            }
            fetchPortfolios(true);
          }}
        />
      )}

      {canBulkImportMortgages && isImportModalOpen && (
        <ImportMortgagesModal
          defaultBank={defaultBankForUser}
          defaultMonth={selectedMonth}
          defaultYear={selectedYear}
          initialFile={selectedImportFile}
          currentUser={currentUser}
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
            fetchPortfolios(true);
          }}
        />
      )}
    </div>
  );
};

export default BankHubPage;
