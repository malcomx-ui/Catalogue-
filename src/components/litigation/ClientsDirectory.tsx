import React, { useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { CaseItem } from '../../types';
import { getEffectiveUser } from '../../lib/supabase';
import { isCaseClosedOrArchived } from '../../utils/legalTeam';
import { extractCaseAdvocateNames } from '../../utils/staffCaseMatching';
import {
  Users,
  Search,
  Building2,
  Briefcase,
  ChevronRight,
  Scale,
  ArrowUpRight,
  ChevronDown,
} from 'lucide-react';
import { StatusBadge } from '../common/StatusBadge';
import { RowActionMenu } from '../common/RowActionMenu';

interface ClientSummary {
  name: string;
  normalizedKey: string;
  partyTypes: string[];
  branches: string[];
  leadCounsel: string[];
  totalMatters: number;
  activeMatters: number;
  closedMatters: number;
  totalClaimUGX: number;
  cases: CaseItem[];
}

export const ClientsDirectory: React.FC = () => {
  const {
    cases,
    branches,
    selectedBranchFilter,
    setSelectedBranchFilter,
    userPermissions,
    currentUser,
    setSelectedCase,
    setSearchQuery,
    navigateToRoute,
  } = useApp();

  const [clientSearch, setClientSearch] = useState('');
  const [statusScope, setStatusScope] = useState<'all' | 'active' | 'closed'>('all');
  const [expandedClientKey, setExpandedClientKey] = useState<string | null>(null);

  const effectiveUser = getEffectiveUser(currentUser);

  const branchScopedCases = useMemo(() => {
    const activeBranchId = userPermissions.canViewAllBranches
      ? selectedBranchFilter
      : (effectiveUser?.branchId || currentUser?.branchId || 'all');

    if (activeBranchId === 'all') return cases;

    const targetBranch = branches.find((b) => b.id === activeBranchId);
    const targetCity = (targetBranch?.city || '').toLowerCase();
    const targetName = (targetBranch?.name || effectiveUser?.branchName || '').toLowerCase();

    return cases.filter((c) => {
      const bId = c.branchId;
      const bName = (c.branch || c.branchName || '').toLowerCase();
      return (
        (activeBranchId && bId === activeBranchId) ||
        (targetCity && bName.includes(targetCity)) ||
        (targetName && bName.includes(targetName))
      );
    });
  }, [cases, branches, selectedBranchFilter, userPermissions.canViewAllBranches, effectiveUser?.branchId, effectiveUser?.branchName, currentUser?.branchId]);

  const clients = useMemo(() => {
    const map = new Map<string, ClientSummary>();

    const registerClient = (rawName: string, partyType: string, c: CaseItem) => {
      const cleanName = rawName.trim();
      if (!cleanName || cleanName === '-' || cleanName.toLowerCase() === 'unknown') return;
      const key = cleanName.toLowerCase().replace(/\s+/g, ' ');

      let summary = map.get(key);
      if (!summary) {
        summary = {
          name: cleanName,
          normalizedKey: key,
          partyTypes: [],
          branches: [],
          leadCounsel: [],
          totalMatters: 0,
          activeMatters: 0,
          closedMatters: 0,
          totalClaimUGX: 0,
          cases: [],
        };
        map.set(key, summary);
      }

      if (!summary.cases.some((existing) => existing.id === c.id)) {
        summary.cases.push(c);
        summary.totalMatters += 1;
        if (isCaseClosedOrArchived(c)) {
          summary.closedMatters += 1;
        } else {
          summary.activeMatters += 1;
        }
        summary.totalClaimUGX += Number(c.claimValueUGX || 0);
      }

      if (partyType && !summary.partyTypes.includes(partyType)) {
        summary.partyTypes.push(partyType);
      }
      const br = (c.branchName || c.branch || '').trim();
      if (br && !summary.branches.includes(br)) {
        summary.branches.push(br);
      }
      extractCaseAdvocateNames(c).forEach((advName) => {
        if (advName && !summary.leadCounsel.includes(advName)) {
          summary.leadCounsel.push(advName);
        }
      });
    };

    branchScopedCases.forEach((c) => {
      const representedParties = (c.parties || []).filter((p) => p.representedByFirm && p.name);
      if (representedParties.length > 0) {
        representedParties.forEach((p) => registerClient(p.name, p.type, c));
      } else if (c.clientName || c.client) {
        registerClient(String(c.clientName || c.client), 'Firm Client', c);
      } else if (c.title) {
        const vsSplit = c.title.split(/\s+v\.?\s+|\s+vs\.?\s+/i);
        if (vsSplit[0]) {
          registerClient(vsSplit[0], 'Party on Record', c);
        }
      }
    });

    return Array.from(map.values()).sort((a, b) => {
      if (b.activeMatters !== a.activeMatters) return b.activeMatters - a.activeMatters;
      if (b.totalMatters !== a.totalMatters) return b.totalMatters - a.totalMatters;
      return a.name.localeCompare(b.name);
    });
  }, [branchScopedCases]);

  const filteredClients = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    return clients.filter((cl) => {
      if (statusScope === 'active' && cl.activeMatters === 0) return false;
      if (statusScope === 'closed' && cl.closedMatters === 0) return false;
      if (!q) return true;
      return (
        cl.name.toLowerCase().includes(q) ||
        cl.branches.some((b) => b.toLowerCase().includes(q)) ||
        cl.leadCounsel.some((l) => l.toLowerCase().includes(q)) ||
        cl.cases.some((c) => (c.suitNumber || '').toLowerCase().includes(q))
      );
    });
  }, [clients, clientSearch, statusScope]);

  const totalActiveClients = useMemo(
    () => clients.filter((c) => c.activeMatters > 0).length,
    [clients]
  );

  const handleFilterCasesForClient = (clientName: string) => {
    setSearchQuery(clientName);
    navigateToRoute('catalogue');
  };

  return (
    <div className="space-y-5 max-w-7xl mx-auto">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-xs hover:shadow-md transition-shadow">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Litigation</span>
            <span>/</span>
            <span className="text-slate-900 dark:text-slate-100 font-semibold">Clients</span>
          </div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 tracking-tight mt-1">
            Client Registry &amp; Represented Parties
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Consolidated directory of represented litigants, institutional clients, and linked court files.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="text-right pr-3 border-r border-slate-200 dark:border-slate-800">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 block">Registered Clients</span>
            <span className="text-lg font-bold text-slate-900 dark:text-slate-100 tabular-nums font-mono">{clients.length}</span>
          </div>
          <div className="text-right">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 block">With Active Suits</span>
            <span className="text-lg font-bold text-emerald-700 dark:text-emerald-400 tabular-nums font-mono">{totalActiveClients}</span>
          </div>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={clientSearch}
            onChange={(e) => setClientSearch(e.target.value)}
            placeholder="Search client name, suit number, lead advocate, or station..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-xl focus:bg-white dark:focus:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {userPermissions.canViewAllBranches && (
            <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 rounded-xl px-2.5 py-1.5">
              <Building2 className="w-3.5 h-3.5 text-slate-400" />
              <select
                value={selectedBranchFilter}
                onChange={(e) => setSelectedBranchFilter(e.target.value)}
                className="text-xs font-medium text-slate-700 dark:text-slate-200 bg-transparent focus:outline-none cursor-pointer"
                aria-label="Filter clients by branch"
              >
                <option value="all">All Branches</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.city} {b.isHeadquarters ? '(HQ)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="inline-flex rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-[#EBEEF2] dark:bg-[#171C22] p-0.5">
            {(['all', 'active', 'closed'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setStatusScope(mode)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-[4px] transition whitespace-nowrap shrink-0 cursor-pointer ${
                  statusScope === mode
                    ? 'bg-[#0070F2] text-white'
                    : 'text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-white'
                }`}
              >
                {mode === 'all' ? 'All Clients' : mode === 'active' ? 'Active Matters' : 'Closed Matters'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Clients Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-xs hover:shadow-md transition-shadow overflow-hidden">
        {filteredClients.length === 0 ? (
          <div className="py-14 px-6 text-center">
            <Users className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2.5" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">No Matching Clients Found</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
              Adjust your branch or search filter, or register a new litigation matter to populate client records.
            </p>
            <button
              type="button"
              onClick={() => navigateToRoute('catalogue')}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold rounded-md transition whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Briefcase className="w-3.5 h-3.5" />
              <span>Go to Cases</span>
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 dark:bg-slate-800/60 border-b border-slate-200/80 dark:border-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 divide-x divide-slate-200/60 dark:divide-slate-800">
                  <th className="py-3.5 px-4">Client / Represented Party</th>
                  <th className="py-3.5 px-4">Capacity</th>
                  <th className="py-3.5 px-4">Branch Station</th>
                  <th className="py-3.5 px-4">Lead Counsel</th>
                  <th className="py-3.5 px-4 text-right">Active</th>
                  <th className="py-3.5 px-4 text-right">Total</th>
                  <th className="py-3.5 px-4 text-right">Claim Value (UGX)</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {filteredClients.map((cl) => {
                  const isExpanded = expandedClientKey === cl.normalizedKey;
                  return (
                    <React.Fragment key={cl.normalizedKey}>
                      <tr
                        onClick={() => setExpandedClientKey(isExpanded ? null : cl.normalizedKey)}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors cursor-pointer divide-x divide-slate-100/70 dark:divide-slate-800"
                      >
                        <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">
                          <div className="flex items-center gap-2">
                            <ChevronRight
                              className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 shrink-0 ${
                                isExpanded ? 'rotate-90 text-slate-700 dark:text-slate-200' : ''
                              }`}
                            />
                            <span>{cl.name}</span>
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                          {cl.partyTypes.slice(0, 2).join(', ') || 'Client'}
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                          {cl.branches.slice(0, 2).join(', ') || '-'}
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                          {cl.leadCounsel.slice(0, 2).join(', ') || 'Unassigned'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                          {cl.activeMatters}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                          {cl.totalMatters}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {cl.totalClaimUGX > 0 ? cl.totalClaimUGX.toLocaleString() : '-'}
                        </td>
                        <td className="py-3 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                          <RowActionMenu
                            ariaLabel={`Actions for ${cl.name}`}
                            items={[
                              {
                                id: 'view-matters',
                                label: 'View Client Matters',
                                icon: <ArrowUpRight className="w-3.5 h-3.5" />,
                                onClick: () => handleFilterCasesForClient(cl.name),
                              },
                              {
                                id: 'toggle-files',
                                label: isExpanded ? 'Collapse Court Files' : `Expand Files (${cl.cases.length})`,
                                icon: <ChevronDown className="w-3.5 h-3.5" />,
                                onClick: () => setExpandedClientKey(isExpanded ? null : cl.normalizedKey),
                              },
                            ]}
                          />
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-slate-50/70 dark:bg-slate-800/40">
                          <td colSpan={8} className="px-6 py-4 border-t border-slate-100 dark:border-slate-800">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2.5 tabular-nums">
                              Linked Court Files ({cl.cases.length})
                            </div>
                            <div className="divide-y divide-slate-200/70 dark:divide-slate-800 border border-slate-200/80 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 overflow-hidden">
                              {cl.cases.map((c) => (
                                <div
                                  key={c.id}
                                  onClick={() => setSelectedCase(c)}
                                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer transition-colors"
                                >
                                  <div className="flex items-center gap-3 min-w-0">
                                    <Scale className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                    <span className="font-mono tabular-nums text-[11px] font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                                      {c.suitNumber || c.firmRefNumber}
                                    </span>
                                    <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                                      {c.title}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                                    <span>{c.branchName || c.branch}</span>
                                    <StatusBadge status={c.status || 'Active'} size="xs" />
                                  </div>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default ClientsDirectory;
