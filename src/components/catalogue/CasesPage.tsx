import React, { useState, useEffect } from 'react';
import { mapRowToCase, canUserModifyCase, resolveBranchId, isManagingPartnerUser, isKampalaCaseEditAdminUser, PocketBaseService } from '../../lib/supabase';
import { getPbAuthToken } from '../../lib/pocketbase';
import { useApp } from '../../context/AppContext';
import { Lock, CheckCircle2, Search, Eye, Edit3 } from 'lucide-react';
import { StatusBadge } from '../common/StatusBadge';
import { RowActionMenu } from '../common/RowActionMenu';

export interface CasesPageProps {
  userSession?: {
    user?: any;
    profile?: {
      role?: string;
      branch?: string;
      full_name?: string;
    };
  };
}

export default function CasesPage({ userSession }: CasesPageProps) {
  const { currentUser, setSelectedCase, cases: contextCases } = useApp();
  const [cases, setCases] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);

  // Fallback to active app context user session if prop not supplied
  const effectiveUser = userSession?.user || currentUser;

  const normalizeCasesForDirectory = (rawList: any[]) => {
    return (Array.isArray(rawList) ? rawList : []).map((c: any) => {
      const branchName = c.assigned_branch || c.branchName || c.branch || c.branch_name || 'Kampala Central (Head Office)';
      return {
        ...c,
        id: c.id !== undefined && c.id !== null ? String(c.id) : '',
        case_number: c.case_no || c.mk_case_no || c.case_number || c.suit_number || c.suitNumber || 'Suit Pending',
        suit_no: c.suit_no || c.file_code || '',
        case_title: c.case_title || c.title || 'Litigation Matter',
        client_name: c.client_name || c.clientName || c.client || 'Client',
        lawyer:
          c.lead_advocates ||
          c.lawyer ||
          c.lead_advocate ||
          c.leadAdvocate ||
          c.person_in_conduct ||
          'Counsel Assigned',
        branch: branchName,
        branch_name: branchName,
        branch_id: c.branch_id || c.branchId || resolveBranchId(undefined, branchName),
        status: c.status || 'Active',
      };
    });
  };

  useEffect(() => {
    const trimmed = searchQuery.trim().toLowerCase();
    if (Array.isArray(contextCases) && contextCases.length > 0) {
      const filtered = trimmed
        ? contextCases.filter((c: any) =>
            [
              c?.case_no,
              c?.case_number,
              c?.suitNumber,
              c?.mk_case_no,
              c?.suit_no,
              c?.file_code,
              c?.title,
              c?.case_title,
              c?.client,
              c?.clientName,
              c?.client_name,
              c?.leadAdvocate,
              c?.person_in_conduct,
              c?.branchName,
              c?.branch,
              c?.status,
            ].some((v) => String(v || '').toLowerCase().includes(trimmed))
          )
        : contextCases;
      setCases(normalizeCasesForDirectory(filtered));
      return;
    }
    fetchCases();
  }, [searchQuery, contextCases]);

  const fetchCases = async () => {
    setLoading(true);
    try {
      const trimmed = searchQuery.trim();
      const url = trimmed ? `/api/cases?q=${encodeURIComponent(trimmed)}` : '/api/cases';
      const token = getPbAuthToken();
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(url, { cache: 'no-store', headers });
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      const json = contentType.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.success && Array.isArray(json.data) && json.data.length > 0) {
        setCases(normalizeCasesForDirectory(json.data));
        return;
      }
      const pbCases = await PocketBaseService.fetchCases({ forceRefresh: false });
      if (Array.isArray(pbCases)) {
        const lowerQ = trimmed.toLowerCase();
        const filtered = lowerQ
          ? pbCases.filter((c: any) =>
              [
                c?.case_no,
                c?.case_number,
                c?.suitNumber,
                c?.suit_no,
                c?.title,
                c?.clientName,
                c?.leadAdvocate,
                c?.branchName,
                c?.status,
              ].some((v) => String(v || '').toLowerCase().includes(lowerQ))
            )
          : pbCases;
        setCases(normalizeCasesForDirectory(filtered));
      }
    } catch (error: any) {
      console.error('Error searching cases:', error.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Cases Directory</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Global firm transparency · Read access across all branches · Mutations strictly branch-isolated
          </p>
        </div>

        {/* Search Bar Container */}
        <div className="w-full md:w-[420px]">
          <div className="relative">
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
              <Search className="h-4 w-4 text-slate-400" />
            </div>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by client, MK case no, suit no, lawyer, title..."
              className="block w-full pl-10 pr-10 py-2.5 border border-slate-200/80 dark:border-slate-700 rounded-xl leading-5 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm shadow-xs transition-all"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-xs font-medium text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                Clear
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Results Table */}
      <div className="bg-white dark:bg-slate-900 shadow-xs rounded-2xl border border-slate-200/80 dark:border-slate-800 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-500 dark:text-slate-400 text-sm">Searching records...</div>
        ) : cases.length === 0 ? (
          <div className="p-12 text-center text-slate-500 dark:text-slate-400 text-sm">
            No cases match your search criteria.
          </div>
        ) : (
          <>
          <div className="hidden md:block overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200/80 dark:divide-slate-800 border-collapse">
              <thead className="bg-slate-50/90 dark:bg-slate-800/60 border-b border-slate-200/80 dark:border-slate-800">
                <tr className="divide-x divide-slate-200/60 dark:divide-slate-800">
                  <th className="px-3 py-3.5 w-12 text-center text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">No.</th>
                  <th className="px-5 py-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">MK Case No</th>
                  <th className="px-5 py-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Case Title</th>
                  <th className="px-5 py-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Client</th>
                  <th className="px-5 py-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Lead Counsel</th>
                  <th className="px-5 py-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Branch</th>
                  <th className="px-5 py-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Status</th>
                  <th className="px-5 py-3.5 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Access</th>
                  <th className="px-5 py-3.5 text-right text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider w-14">Actions</th>
                </tr>
              </thead>
              <tbody className="bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
                {cases.map((c, idx) => {
                  const canModify = canUserModifyCase(effectiveUser, c);
                  return (
                    <tr
                      key={c.id}
                      onClick={() => {
                        if (setSelectedCase) {
                          setSelectedCase(mapRowToCase(c));
                        }
                      }}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors cursor-pointer divide-x divide-slate-100/70 dark:divide-slate-800/70"
                    >
                      <td className="px-3 py-3.5 w-12 text-center whitespace-nowrap text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500">
                        {idx + 1}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-xs">
                        <div className="font-mono tabular-nums font-bold text-indigo-600 dark:text-indigo-400" title="MK Case No.">
                          {c.case_number}
                        </div>
                        {c.suit_no && (
                          <div className="text-[10px] text-blue-700 dark:text-blue-400 font-mono tabular-nums font-medium truncate" title="Court Registry Suit No.">
                            Suit: {c.suit_no}
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-xs text-slate-900 dark:text-slate-100 font-medium max-w-xs truncate">
                        {c.case_title}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-xs text-slate-600 dark:text-slate-300">
                        {c.client_name}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-xs text-slate-600">
                        {c.lawyer}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-xs">
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-800 border border-slate-200">
                          {c.branch}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-xs">
                        <StatusBadge status={c.status || 'Active'} />
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-xs">
                        {canModify ? (
                          <StatusBadge
                            tone="emerald"
                            showDot={false}
                            icon={<CheckCircle2 className="w-3 h-3 text-emerald-600" />}
                            label="Full Access"
                          />
                        ) : (
                          <StatusBadge
                            tone="amber"
                            showDot={false}
                            icon={<Lock className="w-3 h-3 text-amber-600" />}
                            label="View Only"
                          />
                        )}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-right text-xs">
                        <RowActionMenu
                          ariaLabel={`Actions for ${c.case_number}`}
                          items={[
                            {
                              id: 'inspect',
                              label: 'Inspect Dossier',
                              icon: <Eye className="w-3.5 h-3.5" />,
                              onClick: () => setSelectedCase?.(mapRowToCase(c)),
                            },
                            {
                              id: 'edit',
                              label: canModify ? 'Edit Matter' : 'Edit (View Only)',
                              icon: <Edit3 className="w-3.5 h-3.5" />,
                              disabled: !canModify,
                              disabledReason: isManagingPartnerUser(effectiveUser)
                                ? 'View-Only: Editing is restricted to Kampala Office cases (notes and CSV export enabled firm-wide).'
                                : isKampalaCaseEditAdminUser(effectiveUser)
                                ? 'View-Only: Editing is restricted to Kampala Office cases.'
                                : 'Branch custody isolation: View-only outside assigned branch.',
                              onClick: () => setSelectedCase?.(mapRowToCase(c)),
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Directory Cards (< md screens) */}
          <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
            {cases.map((c, idx) => {
              const canModify = canUserModifyCase(effectiveUser, c);
              return (
                <div
                  key={c.id || `mob-dir-${idx}`}
                  onClick={() => {
                    if (setSelectedCase) {
                      setSelectedCase(mapRowToCase(c));
                    }
                  }}
                  className="p-4 hover:bg-slate-50/80 dark:hover:bg-slate-800/50 cursor-pointer space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono tabular-nums text-xs font-bold text-indigo-600 dark:text-indigo-400 break-all">
                        #{idx + 1} · {c.case_number}
                      </div>
                      {c.suit_no && (
                        <div className="text-[10px] text-blue-700 dark:text-blue-400 font-mono tabular-nums mt-0.5">
                          Suit: {c.suit_no}
                        </div>
                      )}
                    </div>
                    <StatusBadge size="xs" status={c.status || 'Active'} />
                  </div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 leading-snug break-words">
                    {c.case_title}
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300">
                    {c.client_name} · {c.lawyer}
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 truncate">
                      {c.branch}
                    </span>
                    {canModify ? (
                      <StatusBadge
                        tone="emerald"
                        size="xs"
                        showDot={false}
                        icon={<CheckCircle2 className="w-3 h-3 text-emerald-600" />}
                        label="Full Access"
                      />
                    ) : (
                      <StatusBadge
                        tone="amber"
                        size="xs"
                        showDot={false}
                        icon={<Lock className="w-3 h-3 text-amber-600" />}
                        label="View Only"
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          </>
        )}
      </div>
    </div>
  );
}
