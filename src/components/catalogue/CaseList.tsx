import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { CaseItem } from '../../types';
import { canUserModifyCase, getEffectiveUser, isUserAdmin, isManagingPartnerUser, isKampalaCaseEditAdminUser } from '../../lib/supabase';
import CasesPage from './CasesPage';
import {
  Search,
  Filter,
  Calendar,
  Building2,
  ChevronRight,
  Gavel,
  Plus,
  Eye,
  FileText,
  Clock,
  Upload,
  FileSpreadsheet,
  Trash2,
  Briefcase,
  UserCheck,
  X,
  Scale,
  ShieldCheck,
  Layers,
  Edit3,
  Copy,
  RefreshCw,
} from 'lucide-react';
import { StatusBadge } from '../common/StatusBadge';
import { RowActionMenu } from '../common/RowActionMenu';
import { showCleanMessage } from '../../utils/notification';
import { extractCaseAdvocateNames } from '../../utils/staffCaseMatching';

export const CaseList: React.FC = () => {
  const {
    cases,
    filteredCases,
    setSelectedCase,
    setIsNewCaseModalOpen,
    setIsImportModalOpen,
    selectedBranchFilter,
    setSelectedBranchFilter,
    selectedLawyerFilter,
    setSelectedLawyerFilter,
    selectedCaseStaffFilter,
    setSelectedCaseStaffFilter,
    branches,
    searchQuery,
    setSearchQuery,
    userPermissions,
    currentUser,
    exportCatalogueToCsv,
    fetchFreshDataFromSupabase,
  } = useApp();

  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [divisionFilter, setDivisionFilter] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'table' | 'cards' | 'directory'>('table');
  const [isSyncingCases, setIsSyncingCases] = useState<boolean>(false);
  const hasTriggeredInitialCaseSyncRef = useRef<boolean>(false);

  const handleManualRefreshCases = React.useCallback(async () => {
    setIsSyncingCases(true);
    try {
      await fetchFreshDataFromSupabase({ forceRefresh: true });
    } finally {
      setIsSyncingCases(false);
    }
  }, [fetchFreshDataFromSupabase]);

  useEffect(() => {
    if (cases.length > 0 || hasTriggeredInitialCaseSyncRef.current) return;
    hasTriggeredInitialCaseSyncRef.current = true;
    let active = true;
    setIsSyncingCases(true);
    fetchFreshDataFromSupabase({ forceRefresh: true })
      .catch(() => {})
      .finally(() => {
        if (active) setIsSyncingCases(false);
      });
    return () => {
      active = false;
    };
  }, [cases.length, fetchFreshDataFromSupabase]);

  const effectiveUser = React.useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const isManagingPartnerRole = isManagingPartnerUser(effectiveUser);
  const isKampalaAdminScoped = isKampalaCaseEditAdminUser(effectiveUser);
  const isGlobalAdmin = isUserAdmin(effectiveUser) && !isKampalaAdminScoped;
  const activeFilterBranchObj = React.useMemo(
    () => (selectedBranchFilter !== 'all' ? branches.find((b) => b.id === selectedBranchFilter) : undefined),
    [selectedBranchFilter, branches]
  );
  const isViewingForeignBranch = React.useMemo(() => {
    if (isGlobalAdmin || selectedBranchFilter === 'all') return false;
    return !canUserModifyCase(effectiveUser, {
      branchId: selectedBranchFilter,
      branchName: activeFilterBranchObj?.name || '',
    });
  }, [isGlobalAdmin, selectedBranchFilter, activeFilterBranchObj, effectiveUser]);
  const canAddInCurrentView = Boolean(userPermissions?.canCreateCases && !isViewingForeignBranch);
  const addCaseDisabledReason = isViewingForeignBranch
    ? `View-Only Mode: Adding cases is disabled while viewing ${activeFilterBranchObj?.name || 'another branch'}. Switch to ${effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch'} or All Branches.`
    : 'Manually Type / Register New Case';

  // Extract all distinct lawyers from cases and firm legal staff within user's branch scope
  const lawyerOptions = React.useMemo(() => {
    const lawyerMap = new Map<string, number>();

    const visibleBranches = userPermissions.canViewAllBranches
      ? branches
      : branches.filter((b) => b.id === (effectiveUser?.branchId || currentUser?.branchId));

    // Seed from active legal staff across visible branches
    visibleBranches.forEach((b) => {
      b.staff?.forEach((s) => {
        if (s.role === 'partner' || s.role === 'team_lead' || s.role === 'lawyer') {
          if (!lawyerMap.has(s.name)) {
            lawyerMap.set(s.name, 0);
          }
        }
      });
      if (b.leadAdvocate && !lawyerMap.has(b.leadAdvocate)) {
        lawyerMap.set(b.leadAdvocate, 0);
      }
      if (b.teamLead && !lawyerMap.has(b.teamLead)) {
        lawyerMap.set(b.teamLead, 0);
      }
    });

    const visibleCases = userPermissions.canViewAllBranches
      ? cases
      : cases.filter((c) => {
          const userBranchId = effectiveUser?.branchId || currentUser?.branchId;
          const userBranchName = effectiveUser?.branchName || currentUser?.branchName || '';
          const targetBranch = branches.find((b) => b.id === userBranchId);
          const targetCity = targetBranch?.city?.toLowerCase() || '';
          const targetName = (targetBranch?.name || userBranchName).toLowerCase();
          const bName = (c.branch || c.branchName || '').toLowerCase();
          return (
            (userBranchId && c.branchId === userBranchId) ||
            (targetCity && bName.includes(targetCity)) ||
            (targetName && bName.includes(targetName))
          );
        });

    // Count appearances in matters across ALL advocates (lead, co-counsel, assisting, nested)
    visibleCases.forEach((c) => {
      const caseLawyers = extractCaseAdvocateNames(c);
      caseLawyers.forEach((lawyer) => {
        lawyerMap.set(lawyer, (lawyerMap.get(lawyer) || 0) + 1);
      });
    });

    if (selectedCaseStaffFilter?.name?.trim()) {
      const scopedName = selectedCaseStaffFilter.name.trim();
      if (!lawyerMap.has(scopedName)) {
        lawyerMap.set(scopedName, filteredCases.length);
      }
    }

    return Array.from(lawyerMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return a.name.localeCompare(b.name);
      });
  }, [cases, filteredCases.length, branches, userPermissions.canViewAllBranches, effectiveUser?.branchId, effectiveUser?.branchName, currentUser?.branchId, currentUser?.branchName, selectedCaseStaffFilter?.name]);

  const displayCases = filteredCases.filter((c) => {
    if (statusFilter !== 'all') {
      const caseStatus = (c.status || 'Active').trim();
      const statusLower = caseStatus.toLowerCase();
      const filterLower = statusFilter.toLowerCase();

      if (filterLower === 'closed') {
        // Matches exact 'Closed', 'Concluded', 'Disposed', or explicit year of closure (excluding pure 'Archived' if user is filtering by Closed vs Archived)
        const isClosed =
          statusLower === 'closed' ||
          statusLower.includes('closed') ||
          statusLower.includes('concluded') ||
          statusLower.includes('disposed') ||
          (Boolean(c.year_of_closure) && statusLower !== 'archived');
        if (!isClosed) return false;
      } else if (filterLower === 'archived') {
        const isArchived =
          statusLower === 'archived' ||
          statusLower.includes('archived') ||
          (c.file_location || '').toLowerCase().includes('archive');
        if (!isArchived) return false;
      } else if (filterLower === 'at execution' || filterLower === 'execution') {
        const isExecution =
          statusLower === 'at execution' ||
          statusLower.includes('execution') ||
          statusLower.includes('decree') ||
          (c.stage || '').toLowerCase().includes('execution');
        if (!isExecution) return false;
      } else if (filterLower === 'active') {
        const isClosedOrSpecial =
          statusLower === 'closed' ||
          statusLower === 'archived' ||
          statusLower === 'dormant' ||
          statusLower === 'at execution' ||
          Boolean(c.year_of_closure);
        if (isClosedOrSpecial) return false;
        if (!statusLower.includes('active') && !statusLower.includes('ongoing')) return false;
      } else if (filterLower === 'mention') {
        if (!statusLower.includes('mention')) return false;
      } else if (filterLower === 'pending ruling' || filterLower === 'pending ruling / judgment') {
        if (!statusLower.includes('ruling') && !statusLower.includes('judgment')) return false;
      } else if (filterLower === 'pending') {
        if (statusLower.includes('ruling') || !statusLower.includes('pending')) return false;
      } else if (filterLower === 'instructions') {
        if (!statusLower.includes('instruction')) return false;
      } else if (filterLower === 'adjourned') {
        if (!statusLower.includes('adjourn')) return false;
      } else if (filterLower === 'dormant') {
        if (!statusLower.includes('dormant') && !statusLower.includes('inactive')) return false;
      } else {
        if (!statusLower.includes(filterLower)) return false;
      }
    }
    if (divisionFilter !== 'all' && !(c.division || '').includes(divisionFilter)) return false;
    return true;
  });

  return (
    <div className="space-y-4">
      {/* Page Title & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Litigation Cases
          </h1>
          <p className="text-[13px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            Managing {displayCases.length} matters {userPermissions.canViewAllBranches ? 'across all branches' : `in ${effectiveUser?.branchName || currentUser?.branchName || 'Assigned Branch'}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg border border-slate-200/80 dark:border-slate-700 text-xs">
            <button
              onClick={() => setViewMode('table')}
              className={`px-2.5 py-1.5 rounded-md font-medium transition-colors min-h-[34px] ${
                viewMode === 'table' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs font-semibold' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Table View
            </button>
            <button
              onClick={() => setViewMode('cards')}
              className={`px-2.5 py-1.5 rounded-md font-medium transition-colors min-h-[34px] ${
                viewMode === 'cards' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs font-semibold' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Cards
            </button>
            <button
              onClick={() => setViewMode('directory')}
              className={`px-2.5 py-1.5 rounded-md font-medium transition-colors min-h-[34px] flex items-center gap-1.5 ${
                viewMode === 'directory' ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-400 shadow-2xs font-semibold' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Cases Directory</span>
            </button>
          </div>

          {/* Export CSV - Super Admin & Managing Partner */}
          {userPermissions.canBulkExport && (
            <button
              type="button"
              onClick={exportCatalogueToCsv}
              className="flex items-center gap-1.5 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors shadow-2xs min-h-[34px] cursor-pointer"
              title="Export visible case list to CSV"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Export CSV</span>
            </button>
          )}

          {/* Import Excel - Strictly Super Admin Only */}
          {userPermissions.canBulkImport && (
            <button
              onClick={() => setIsImportModalOpen(true)}
              className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors shadow-2xs min-h-[34px]"
              title="Super Admin: Bulk Import Excel"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import Excel</span>
            </button>
          )}

          {/* Add Case - Disabled when viewing an external branch for branch-restricted roles */}
          {userPermissions.canCreateCases && !isManagingPartnerRole && (
            <button
              onClick={() => setIsNewCaseModalOpen(true)}
              disabled={!canAddInCurrentView}
              className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-lg text-xs font-medium transition-colors shadow-2xs min-h-[34px] disabled:opacity-45 disabled:cursor-not-allowed"
              title={addCaseDisabledReason}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isViewingForeignBranch ? 'Add Case (View-Only)' : 'Add Case'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Search Bar Container */}
      <div className="w-full md:w-[420px] mb-2">
        <div className="relative">
          <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
            <svg className="h-5 w-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
          </div>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by client, MK case no, suit no, lawyer, title..."
            className="block w-full pl-10 pr-10 py-3 border border-slate-200/80 dark:border-slate-700 rounded-xl leading-5 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm shadow-xs transition-all"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-sm font-medium text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 flex-1 w-full sm:w-auto">
          {/* Branch filter */}
          {userPermissions.canViewAllBranches ? (
            <select
              value={selectedBranchFilter}
              onChange={(e) => setSelectedBranchFilter(e.target.value)}
              className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2 text-[13px] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-blue-600 min-h-[38px] flex-1 sm:flex-initial"
            >
              <option value="all">All Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="bg-blue-50/80 dark:bg-blue-950/40 border border-blue-200/80 dark:border-blue-800/60 rounded-lg px-3 py-2 text-xs font-semibold text-blue-900 dark:text-blue-200 flex items-center gap-1.5 min-h-[38px]">
              <Building2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>Branch: {effectiveUser?.branchName || currentUser?.branchName || 'Assigned Branch'}</span>
              <span className="text-[10px] text-blue-600 dark:text-blue-300 font-mono bg-blue-100 dark:bg-blue-900/60 px-1.5 py-0.5 rounded-full ml-1">Custody</span>
            </div>
          )}

          {/* Status filter */}
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2 text-[13px] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-blue-600 min-h-[38px] flex-1 sm:flex-initial font-medium"
          >
            <option value="all">All Statuses ({filteredCases.length})</option>
            <option value="Active">Active ({filteredCases.filter(c => {
              const s = (c.status || 'Active').toLowerCase();
              return !s.includes('closed') && !s.includes('archived') && !s.includes('dormant') && !s.includes('execution') && (s.includes('active') || s.includes('ongoing'));
            }).length})</option>
            <option value="Mention">Mention ({filteredCases.filter(c => (c.status || '').toLowerCase().includes('mention')).length})</option>
            <option value="Pending Ruling / Judgment">Pending Ruling / Judgment ({filteredCases.filter(c => (c.status || '').toLowerCase().includes('ruling') || (c.status || '').toLowerCase().includes('judgment')).length})</option>
            <option value="At Execution">At Execution ({filteredCases.filter(c => {
              const s = (c.status || '').toLowerCase();
              return s.includes('execution') || s.includes('decree') || (c.stage || '').toLowerCase().includes('execution');
            }).length})</option>
            <option value="Closed">Closed ({filteredCases.filter(c => {
              const s = (c.status || '').toLowerCase();
              return (s === 'closed' || s.includes('closed') || s.includes('concluded') || s.includes('disposed') || (Boolean(c.year_of_closure) && s !== 'archived'));
            }).length})</option>
            <option value="Archived">Archived ({filteredCases.filter(c => {
              const s = (c.status || '').toLowerCase();
              return s === 'archived' || s.includes('archived') || (c.file_location || '').toLowerCase().includes('archive');
            }).length})</option>
            <option value="Pending">Pending</option>
            <option value="Instructions">Instructions</option>
            <option value="Adjourned">Adjourned</option>
            <option value="Dormant">Dormant</option>
          </select>

          {/* Division filter */}
          <select
            value={divisionFilter}
            onChange={(e) => setDivisionFilter(e.target.value)}
            className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2 text-[13px] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-blue-600 min-h-[38px] flex-1 sm:flex-initial"
          >
            <option value="all">All Court Divisions</option>
            <option value="Commercial">Commercial Division</option>
            <option value="Land">Land Division</option>
            <option value="Civil">Civil Division</option>
            <option value="Court of Appeal">Court of Appeal</option>
            <option value="Tax Appeals">Tax Appeals</option>
          </select>

          {/* Filter by Lawyer / Counsel */}
          <div className="relative inline-flex items-center flex-1 sm:flex-initial">
            <select
              value={selectedLawyerFilter}
              onChange={(e) => setSelectedLawyerFilter(e.target.value)}
              className={`w-full border rounded-lg pl-7 pr-3 py-2 text-[13px] focus:outline-none transition-colors min-h-[38px] ${
                selectedLawyerFilter !== 'all'
                  ? 'border-indigo-400 dark:border-indigo-500 bg-indigo-50/50 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-200 font-semibold shadow-2xs'
                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 focus:border-blue-600'
              }`}
            >
              <option value="all">
                {lawyerOptions.length > 0 ? `All Lawyers / Counsel (${lawyerOptions.length})` : 'All Lawyers / Counsel'}
              </option>
              {lawyerOptions.map((lawyer) => (
                <option key={lawyer.name} value={lawyer.name}>
                  {lawyer.name} ({lawyer.count} {lawyer.count === 1 ? 'matter' : 'matters'})
                </option>
              ))}
            </select>
            <UserCheck
              className={`w-3.5 h-3.5 absolute left-2 pointer-events-none ${
                selectedLawyerFilter !== 'all' ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400'
              }`}
            />
          </div>

          {/* Active Lawyer / Staff Scope Badge */}
          {(selectedLawyerFilter !== 'all' || selectedCaseStaffFilter) && (
            <span className="inline-flex items-center gap-1.5 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-200 text-[11px] font-medium px-2.5 py-1 rounded-full border border-indigo-200 dark:border-indigo-800/60 shadow-2xs">
              <UserCheck className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
              <span>
                {selectedCaseStaffFilter ? 'Assigned to:' : 'Counsel:'}{' '}
                <strong className="font-semibold">
                  {selectedCaseStaffFilter?.name || selectedLawyerFilter}
                </strong>
              </span>
              <button
                onClick={() => {
                  setSelectedCaseStaffFilter(null);
                  setSelectedLawyerFilter('all');
                }}
                className="hover:bg-indigo-200/80 dark:hover:bg-indigo-800/60 rounded-full p-0.5 text-indigo-600 dark:text-indigo-300 transition-colors cursor-pointer"
                title="Clear staff case filter"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {(selectedBranchFilter !== 'all' || selectedLawyerFilter !== 'all' || selectedCaseStaffFilter || statusFilter !== 'all' || divisionFilter !== 'all' || searchQuery) && (
            <button
              onClick={() => {
                setSelectedBranchFilter('all');
                setSelectedCaseStaffFilter(null);
                setSelectedLawyerFilter('all');
                setStatusFilter('all');
                setDivisionFilter('all');
                setSearchQuery('');
              }}
              className="text-xs text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 font-medium px-2 py-1 cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>

        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          Showing {displayCases.length} of {filteredCases.length}
        </div>
      </div>

      {/* Main Views */}
      {viewMode === 'directory' ? (
        <CasesPage
          userSession={{
            user: currentUser,
            profile: {
              role: effectiveUser?.role || currentUser?.role,
              branch: effectiveUser?.branchName || currentUser?.branchName,
              full_name: effectiveUser?.name || currentUser?.name,
            },
          }}
        />
      ) : viewMode === 'table' ? (
        <>
        <div className="hidden md:block bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px] leading-snug tabular-nums border-collapse">
              <thead className="bg-slate-50/90 dark:bg-slate-800/60 border-b border-slate-200/80 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold uppercase text-[11.5px] tracking-wider">
                <tr className="divide-x divide-slate-200/60 dark:divide-slate-800">
                  <th className="py-3.5 px-3 w-12 text-center">No.</th>
                  <th className="py-3.5 px-4">MK File No.</th>
                  <th className="py-3.5 px-4">Case Title &amp; Parties</th>
                  <th className="py-3.5 px-4">Court &amp; Division</th>
                  <th className="py-3.5 px-4">Branch</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4">Next Hearing</th>
                  <th className="py-3.5 px-4">Lead Counsel</th>
                  <th className="py-3.5 px-4 text-right w-14">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {displayCases.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-12 text-center text-slate-500 dark:text-slate-400 text-xs">
                      {selectedLawyerFilter !== 'all' || selectedCaseStaffFilter ? (
                        <div className="max-w-md mx-auto py-6 space-y-3">
                          <div className="w-12 h-12 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 rounded-full flex items-center justify-center mx-auto border border-indigo-200 dark:border-indigo-800/60">
                            <UserCheck className="w-6 h-6" />
                          </div>
                          <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
                            {selectedCaseStaffFilter
                              ? `Assigned to: ${selectedCaseStaffFilter.name || selectedLawyerFilter}`
                              : `Counsel: ${selectedLawyerFilter}`}
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                            No cases currently assigned to {selectedCaseStaffFilter?.name || selectedLawyerFilter} match the active branch and status filters.
                          </p>
                          <div className="pt-2 flex items-center justify-center gap-2">
                            <button
                              onClick={() => {
                                setSelectedCaseStaffFilter(null);
                                setSelectedLawyerFilter('all');
                              }}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#0070F2] hover:bg-[#0057D2] text-white rounded-md text-xs font-semibold transition-colors cursor-pointer"
                            >
                              <span>Show All Counsel</span>
                            </button>
                            <button
                              onClick={() => {
                                setSelectedBranchFilter('all');
                                setSelectedCaseStaffFilter(null);
                                setSelectedLawyerFilter('all');
                                setStatusFilter('all');
                                setDivisionFilter('all');
                                setSearchQuery('');
                              }}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                            >
                              <span>Reset All Filters</span>
                            </button>
                          </div>
                        </div>
                      ) : selectedBranchFilter !== 'all' ? (
                        <div className="max-w-md mx-auto py-6 space-y-3">
                          <div className="w-12 h-12 bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 rounded-full flex items-center justify-center mx-auto border border-blue-200 dark:border-blue-800/60">
                            <Building2 className="w-6 h-6" />
                          </div>
                          <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
                            {branches.find((b) => b.id === selectedBranchFilter)?.name || 'Branch Circuit'}
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                            No cases registered for this branch yet.
                            <br />
                            <span className="text-slate-600 dark:text-slate-300 font-medium">All demo records have been permanently cleared for client confidentiality.</span>
                          </p>
                          <div className="pt-2 flex items-center justify-center gap-2">
                            {userPermissions.canBulkImport && (
                              <button
                                onClick={() => setIsImportModalOpen(true)}
                                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold shadow-xs transition-colors"
                              >
                                <Upload className="w-3.5 h-3.5" />
                                <span>Upload Branch Excel File</span>
                              </button>
                            )}
                            {userPermissions.canCreateCases && (
                              <button
                                onClick={() => setIsNewCaseModalOpen(true)}
                                disabled={!canAddInCurrentView}
                                title={addCaseDisabledReason}
                                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-slate-900 dark:bg-amber-500 hover:bg-slate-800 dark:hover:bg-amber-400 text-white dark:text-slate-950 rounded-lg text-xs font-medium shadow-xs transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>{isViewingForeignBranch ? 'Add Case (View-Only)' : 'Add Case Manually'}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      ) : cases.length === 0 ? (
                        <div className="max-w-lg mx-auto py-8 space-y-3.5">
                          <div className="w-13 h-13 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 rounded-full flex items-center justify-center mx-auto border border-emerald-200 dark:border-emerald-800/60 shadow-2xs">
                            <ShieldCheck className="w-7 h-7 text-emerald-600 dark:text-emerald-400" />
                          </div>
                          <div className="space-y-1">
                            <div className="text-base font-bold text-slate-900 dark:text-slate-100">
                              Client Files Secured & Storage Cleared
                            </div>
                            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-[11px] font-semibold">
                              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              <span>0 Cases · 0 Hearings · 0 Documents · 100% Confidential</span>
                            </div>
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                            All demo data, sample litigation records, and mock lawyers have been purged. The catalogue is completely clean and ready for your actual firm matters.
                          </p>
                          <div className="pt-2 flex items-center justify-center gap-2">
                            {userPermissions.canBulkImport && (
                              <button
                                onClick={() => setIsImportModalOpen(true)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold shadow-xs transition-colors"
                              >
                                <Upload className="w-3.5 h-3.5" />
                                <span>Import Firm Excel File</span>
                              </button>
                            )}
                            {userPermissions.canCreateCases && (
                              <button
                                onClick={() => setIsNewCaseModalOpen(true)}
                                disabled={!canAddInCurrentView}
                                title={addCaseDisabledReason}
                                className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 dark:bg-amber-500 hover:bg-slate-800 dark:hover:bg-amber-400 text-white dark:text-slate-950 rounded-lg text-xs font-medium shadow-xs transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>Add Case Manually</span>
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        'No cases found matching your filters.'
                      )}
                    </td>
                  </tr>
                ) : (
                  displayCases.map((caseItem, idx) => {
                    const canModifyRow = canUserModifyCase(effectiveUser, caseItem);
                    const fileRef = caseItem.case_number || caseItem.suitNumber || '';
                    return (
                    <tr
                      key={caseItem.id}
                      onClick={() => setSelectedCase(caseItem)}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50 cursor-pointer transition-colors divide-x divide-slate-100/70 dark:divide-slate-800/70"
                    >
                      <td className="py-3.5 px-3 w-12 text-center text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500 whitespace-nowrap">
                        {idx + 1}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {fileRef ? (
                          <>
                            <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                              {fileRef}
                            </div>
                            {caseItem.suit_no && (
                              <div className="text-[10px] text-blue-700 dark:text-blue-400 font-mono tabular-nums font-medium truncate" title="Court Registry Identifier">
                                Suit: {caseItem.suit_no}
                              </div>
                            )}
                            {caseItem.firmRefNumber && caseItem.firmRefNumber !== fileRef && (
                              <div className="text-[10px] text-slate-400 font-sans tabular-nums">{caseItem.firmRefNumber}</div>
                            )}
                          </>
                        ) : canModifyRow ? (
                          <div
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedCase(caseItem);
                            }}
                            className="inline-flex items-center gap-1 text-[11px] text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200/80 px-2.5 py-0.5 rounded-full font-medium cursor-pointer transition-colors shadow-2xs"
                            title="Click to enter MK File No. manually"
                          >
                            <Plus className="w-2.5 h-2.5" />
                            <span>Enter MK File No.</span>
                          </div>
                        ) : (
                          <span className="text-[11px] italic text-slate-400 dark:text-slate-500">
                            No MK File No.
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 max-w-xs">
                        <div className="font-semibold text-slate-900 dark:text-slate-100 leading-snug truncate">
                          {caseItem.title}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          {caseItem.parties && caseItem.parties.length > 0
                            ? `${caseItem.parties[0]?.name || caseItem.client || ''}${caseItem.parties[1]?.name ? ` v. ${caseItem.parties[1].name}` : caseItem.opposingFirm ? ` v. ${caseItem.opposingFirm}` : ''}`
                            : (caseItem.client || caseItem.clientName || 'Direct Instruction')}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="font-medium text-slate-800 dark:text-slate-200">{(caseItem.division || 'Civil Division').replace('High Court ', '')}</div>
                        <div className="text-[10px] text-slate-400 dark:text-slate-500">{caseItem.presidingJudge}</div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap text-slate-600 dark:text-slate-300 font-medium">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span>{(caseItem.branchName || caseItem.branch || 'Unassigned').replace(' Regional Office', '').replace(' (Head Office)', ' HQ')}</span>
                          {!canModifyRow && (
                            <StatusBadge
                              tone="amber"
                              size="xs"
                              showDot={false}
                              label="View Only"
                              title={
                                isManagingPartnerRole
                                  ? 'View-Only: Editing is restricted to Kampala Office cases (notes and CSV export enabled firm-wide)'
                                  : isKampalaAdminScoped
                                  ? 'View-Only: Editing is restricted to Kampala Office cases'
                                  : 'Branch custody isolation: View only outside your assigned branch'
                              }
                            />
                          )}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <StatusBadge status={caseItem.status || 'Active'} />
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {caseItem.nextHearingDate ? (
                          <div>
                            <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">{caseItem.nextHearingDate}</div>
                            <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate max-w-[120px]">
                              {caseItem.nextHearingPurpose || 'Hearing'}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500">—</span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-slate-700 dark:text-slate-300">
                        {(() => {
                          const caseAdvocates = extractCaseAdvocateNames(caseItem);
                          if (caseAdvocates.length === 0) {
                            return <span className="text-slate-400 dark:text-slate-500">—</span>;
                          }
                          return (
                            <div className="flex flex-wrap items-center gap-1 max-w-[240px]">
                              {caseAdvocates.map((counselName, idx) => {
                                const isActiveFilter =
                                  selectedLawyerFilter.toLowerCase() === counselName.toLowerCase();
                                return (
                                  <button
                                    key={`${counselName}-${idx}`}
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedLawyerFilter(counselName);
                                    }}
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs transition-colors group ${
                                      isActiveFilter
                                        ? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-900 dark:text-indigo-300 font-bold border border-indigo-300 dark:border-indigo-700 shadow-2xs'
                                        : idx === 0
                                        ? 'hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:text-indigo-700 dark:hover:text-indigo-300 text-slate-700 dark:text-slate-300'
                                        : 'bg-slate-100/80 dark:bg-slate-800/80 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:text-indigo-700 dark:hover:text-indigo-300 text-slate-600 dark:text-slate-300'
                                    }`}
                                    title={`Filter catalogue by ${counselName}`}
                                  >
                                    {idx === 0 && (
                                      <UserCheck className="w-3 h-3 text-slate-400 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 shrink-0" />
                                    )}
                                    <span className="truncate max-w-[160px]">{counselName}</span>
                                  </button>
                                );
                              })}
                            </div>
                          );
                        })()}
                      </td>

                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <RowActionMenu
                          ariaLabel={`Actions for ${fileRef || caseItem.title}`}
                          items={[
                            {
                              id: 'view',
                              label: 'Inspect Case Dossier',
                              icon: <Eye className="w-3.5 h-3.5" />,
                              onClick: () => setSelectedCase(caseItem),
                            },
                            {
                              id: 'edit',
                              label: canModifyRow ? 'Edit / Update Matter' : 'Edit (View Only)',
                              icon: <Edit3 className="w-3.5 h-3.5" />,
                              disabled: !canModifyRow,
                              disabledReason: isManagingPartnerRole
                                ? 'View-Only: Editing is restricted to Kampala Office cases (notes and CSV export enabled firm-wide).'
                                : isKampalaAdminScoped
                                ? 'View-Only: Editing is restricted to Kampala Office cases'
                                : `View-Only: Mutations restricted to ${effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch'}`,
                              onClick: () => setSelectedCase(caseItem),
                            },
                            ...(fileRef
                              ? [
                                  {
                                    id: 'copy-ref',
                                    label: 'Copy File Reference',
                                    icon: <Copy className="w-3.5 h-3.5" />,
                                    dividerBefore: true,
                                    onClick: () => {
                                      navigator.clipboard?.writeText(fileRef);
                                      showCleanMessage(`Copied ${fileRef} to clipboard.`, 'info');
                                    },
                                  },
                                ]
                              : []),
                          ]}
                        />
                      </td>
                    </tr>
                  );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Mobile Litigation Cases Card List (< md screens) */}
        <div className="md:hidden space-y-3">
          {displayCases.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-6 text-center shadow-xs space-y-3">
              {isSyncingCases ? (
                <>
                  <div className="w-11 h-11 bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 rounded-full flex items-center justify-center mx-auto border border-blue-200 dark:border-blue-800/60">
                    <RefreshCw className="w-5 h-5 animate-spin" />
                  </div>
                  <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Syncing Litigation Cases...
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Loading permitted matters from the firm register.
                  </p>
                </>
              ) : selectedLawyerFilter !== 'all' || selectedCaseStaffFilter ? (
                <>
                  <div className="w-11 h-11 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 rounded-full flex items-center justify-center mx-auto border border-indigo-200 dark:border-indigo-800/60">
                    <UserCheck className="w-5 h-5" />
                  </div>
                  <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
                    {selectedCaseStaffFilter
                      ? `Assigned to: ${selectedCaseStaffFilter.name || selectedLawyerFilter}`
                      : `Counsel: ${selectedLawyerFilter}`}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    No cases currently match the active branch and status filters.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCaseStaffFilter(null);
                        setSelectedLawyerFilter('all');
                      }}
                      className="px-3 py-1.5 bg-[#0070F2] text-white rounded-md text-xs font-semibold"
                    >
                      Show All Counsel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedBranchFilter('all');
                        setSelectedCaseStaffFilter(null);
                        setSelectedLawyerFilter('all');
                        setStatusFilter('all');
                        setDivisionFilter('all');
                        setSearchQuery('');
                      }}
                      className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-medium"
                    >
                      Reset Filters
                    </button>
                  </div>
                </>
              ) : selectedBranchFilter !== 'all' ? (
                <>
                  <div className="w-11 h-11 bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 rounded-full flex items-center justify-center mx-auto border border-blue-200 dark:border-blue-800/60">
                    <Building2 className="w-5 h-5" />
                  </div>
                  <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
                    {branches.find((b) => b.id === selectedBranchFilter)?.name || 'Branch Circuit'}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No cases registered for this branch yet.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    {userPermissions.canViewAllBranches && (
                      <button
                        type="button"
                        onClick={() => setSelectedBranchFilter('all')}
                        className="px-3 py-1.5 bg-[#0070F2] text-white rounded-md text-xs font-semibold"
                      >
                        Show All Branches
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleManualRefreshCases}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-medium"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Refresh Cases</span>
                    </button>
                  </div>
                </>
              ) : cases.length === 0 ? (
                <>
                  <div className="w-11 h-11 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 rounded-full flex items-center justify-center mx-auto border border-emerald-200 dark:border-emerald-800/60">
                    <ShieldCheck className="w-6 h-6" />
                  </div>
                  <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    No Litigation Cases Loaded Yet
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Tap refresh to sync the firm register, or adjust active filters to view cases.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleManualRefreshCases}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0070F2] text-white rounded-lg text-xs font-semibold"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Sync / Refresh Cases</span>
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No cases found matching your filters.
                  </p>
                  {(statusFilter !== 'all' || divisionFilter !== 'all' || searchQuery.trim() !== '') && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setStatusFilter('all');
                          setDivisionFilter('all');
                          setSearchQuery('');
                        }}
                        className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-medium"
                      >
                        Reset Filters
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            displayCases.map((caseItem, idx) => {
              const canModifyRow = canUserModifyCase(effectiveUser, caseItem);
              const fileRef = caseItem.case_number || caseItem.suitNumber || '';
              const partySummary =
                caseItem.parties && caseItem.parties.length > 0
                  ? `${caseItem.parties[0]?.name || caseItem.client || ''}${
                      caseItem.parties[1]?.name
                        ? ` v. ${caseItem.parties[1].name}`
                        : caseItem.opposingFirm
                        ? ` v. ${caseItem.opposingFirm}`
                        : ''
                    }`
                  : caseItem.client || caseItem.clientName || 'Direct Instruction';
              const caseAdvocates = extractCaseAdvocateNames(caseItem);
              const branchShort = (caseItem.branchName || caseItem.branch || 'Unassigned')
                .replace(' Regional Office', '')
                .replace(' (Head Office)', ' HQ');

              return (
                <div
                  key={caseItem.id}
                  onClick={() => setSelectedCase(caseItem)}
                  className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs active:scale-[0.99] cursor-pointer transition-all space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                        #{idx + 1}
                      </span>
                      {fileRef ? (
                        <span className="font-mono tabular-nums text-xs font-semibold text-slate-900 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-md break-all">
                          {fileRef}
                        </span>
                      ) : canModifyRow ? (
                        <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200/80 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                          <Plus className="w-2.5 h-2.5" />
                          <span>Enter MK File No.</span>
                        </span>
                      ) : (
                        <span className="text-[11px] italic text-slate-400 dark:text-slate-500">
                          No MK File No.
                        </span>
                      )}
                      {caseItem.suit_no && (
                        <span className="font-mono tabular-nums text-[10px] text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/50 border border-blue-200/80 dark:border-blue-800/60 px-2 py-0.5 rounded-md">
                          Suit: {caseItem.suit_no}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <StatusBadge size="xs" status={caseItem.status || 'Active'} />
                    </div>
                  </div>

                  <div className="space-y-0.5">
                    <h3 className="font-semibold text-sm text-slate-900 dark:text-slate-100 leading-snug break-words">
                      {caseItem.title || 'Untitled Matter'}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2 break-words">
                      {partySummary}
                    </p>
                  </div>

                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2 text-[11px]">
                    <div className="min-w-0">
                      <span className="text-slate-400 dark:text-slate-500 block text-[10px]">Branch</span>
                      <div className="flex items-center gap-1 flex-wrap mt-0.5">
                        <span className="font-medium text-slate-700 dark:text-slate-200 truncate">
                          {branchShort}
                        </span>
                        {!canModifyRow && (
                          <StatusBadge
                            tone="amber"
                            size="xs"
                            showDot={false}
                            label="View Only"
                          />
                        )}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <span className="text-slate-400 dark:text-slate-500 block text-[10px]">Court &amp; Division</span>
                      <span className="font-medium text-slate-700 dark:text-slate-200 block truncate mt-0.5">
                        {(caseItem.division || 'Civil Division').replace('High Court ', '')}
                      </span>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0 flex items-center gap-1.5 text-slate-600 dark:text-slate-300 truncate">
                      <UserCheck className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="truncate">
                        {caseAdvocates.length > 0 ? caseAdvocates.join(', ') : 'Unassigned'}
                      </span>
                    </div>
                    {caseItem.nextHearingDate && (
                      <span className="font-mono tabular-nums text-[11px] font-semibold text-slate-900 dark:text-slate-100 bg-slate-50 dark:bg-slate-800 px-2 py-0.5 rounded-md shrink-0">
                        {caseItem.nextHearingDate}
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
        </>
      ) : displayCases.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-8 text-center shadow-xs">
          {cases.length === 0 ? (
            <div className="max-w-md mx-auto space-y-3.5">
              <div className="w-13 h-13 bg-emerald-50 text-emerald-600 rounded-full flex items-center justify-center mx-auto border border-emerald-200 shadow-2xs">
                <ShieldCheck className="w-7 h-7" />
              </div>
              <div className="space-y-1">
                <div className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Client Files Secured & Storage Cleared
                </div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span>0 Cases · 0 Hearings · 0 Documents</span>
                </div>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                All client matters and demo data have been completely cleared for confidentiality. You can import your firm litigation spreadsheet or register matters manually.
              </p>
              <div className="pt-2 flex items-center justify-center gap-2">
                {userPermissions.canBulkImport && (
                  <button
                    onClick={() => setIsImportModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold shadow-xs transition-colors"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Upload Excel File</span>
                  </button>
                )}
                {userPermissions.canCreateCases && (
                  <button
                    onClick={() => setIsNewCaseModalOpen(true)}
                    disabled={!canAddInCurrentView}
                    title={addCaseDisabledReason}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-medium shadow-xs transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{isViewingForeignBranch ? 'Add Case (View-Only)' : 'Add Single Case'}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400">No cases found matching your filters.</p>
          )}
        </div>
      ) : (
        /* Cards View */
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {displayCases.map((caseItem) => (
            <div
              key={caseItem.id}
              onClick={() => setSelectedCase(caseItem)}
              className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 shadow-xs hover:shadow-md cursor-pointer transition-all flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {caseItem.case_number || caseItem.suitNumber ? (
                      <span className="font-mono tabular-nums text-xs font-semibold text-slate-900 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 rounded-full">
                        {caseItem.case_number || caseItem.suitNumber}
                      </span>
                    ) : canUserModifyCase(effectiveUser, caseItem) ? (
                      <span className="text-[11px] font-medium text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 px-2.5 py-0.5 rounded-full border border-amber-200/80 dark:border-amber-800/60 inline-flex items-center gap-1 shadow-2xs">
                        <Plus className="w-2.5 h-2.5" /> Enter MK File No.
                      </span>
                    ) : (
                      <span className="text-[11px] italic text-slate-400 dark:text-slate-500">
                        No MK File No.
                      </span>
                    )}
                    {caseItem.suit_no && (
                      <span className="font-mono tabular-nums text-[10px] text-blue-800 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/60 px-2 py-0.5 rounded-full font-medium" title="Court Registry Identifier">
                        Suit: {caseItem.suit_no}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                    {!canUserModifyCase(effectiveUser, caseItem) && (
                      <StatusBadge
                        tone="amber"
                        size="xs"
                        showDot={false}
                        label="View Only"
                        title={
                          isManagingPartnerRole
                            ? 'View-Only: Editing is restricted to Kampala Office cases (notes and CSV export enabled firm-wide)'
                            : isKampalaAdminScoped
                            ? 'View-Only: Editing is restricted to Kampala Office cases'
                            : 'Branch custody isolation: View only outside your assigned branch'
                        }
                      />
                    )}
                    <StatusBadge size="xs" status={caseItem.status || 'Active'} />
                  </div>
                </div>

                <h3 className="font-semibold text-sm text-slate-900 dark:text-slate-100 mt-2.5 leading-snug">
                  {caseItem.title}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                  {caseItem.briefSummary}
                </p>

                <div className="mt-3.5 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span>Court:</span>
                    <strong className="text-slate-700 dark:text-slate-300 font-medium">{caseItem.division}</strong>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>Branch:</span>
                    <span className="text-slate-700 dark:text-slate-300">{caseItem.branchName}</span>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="shrink-0">Counsel:</span>
                    {(() => {
                      const caseAdvocates = extractCaseAdvocateNames(caseItem);
                      if (caseAdvocates.length === 0) {
                        return <span className="text-slate-400 dark:text-slate-500">—</span>;
                      }
                      return (
                        <div className="flex flex-wrap justify-end gap-1">
                          {caseAdvocates.map((counselName, idx) => {
                            const isActiveFilter =
                              selectedLawyerFilter.toLowerCase() === counselName.toLowerCase();
                            return (
                              <button
                                key={`${counselName}-${idx}`}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedLawyerFilter(counselName);
                                }}
                                className={`text-xs font-medium inline-flex items-center gap-1 transition-colors ${
                                  isActiveFilter
                                    ? 'text-indigo-700 dark:text-indigo-300 font-bold bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 rounded-full border border-indigo-200 dark:border-indigo-700 shadow-2xs'
                                    : idx === 0
                                    ? 'text-slate-700 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300 hover:underline'
                                    : 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded-full hover:text-indigo-700 dark:hover:text-indigo-300'
                                }`}
                                title={`Filter catalogue by ${counselName}`}
                              >
                                {idx === 0 && <UserCheck className="w-3 h-3 text-slate-400 shrink-0" />}
                                <span>{counselName}</span>
                              </button>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </div>

              {caseItem.nextHearingDate && (
                <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs bg-slate-50 dark:bg-slate-800/60 px-3 py-2 rounded-xl">
                  <span className="text-slate-500 dark:text-slate-400">Next Hearing:</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{caseItem.nextHearingDate}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
