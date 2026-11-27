import { PocketBaseService } from '../lib/supabase';
import { CaseItem } from '../types';

export interface CaseReportSummary {
  branch_id?: string;
  total_cases: number;
  active_cases: number;
  pending_cases: number;
  closed_cases: number;
  archived_cases: number;
  urgent_cases: number;
  total_claim_value: number;
  stages: Record<string, number>;
  divisions: Record<string, number>;
  source?: 'pocketbase' | 'practice_cache';
}

/**
 * Loads live aggregated case statistics from PocketBase `cases` (or supplied practice cache).
 */
export async function loadCaseReport(
  branchId?: string | null,
  fallbackCases?: CaseItem[]
): Promise<CaseReportSummary | null> {
  const queryBranch = !branchId || branchId === 'all' ? null : branchId;
  let sourceCases = Array.isArray(fallbackCases) && fallbackCases.length > 0 ? fallbackCases : [];
  let source: 'pocketbase' | 'practice_cache' = 'practice_cache';

  if (sourceCases.length === 0) {
    try {
      const liveCases = await PocketBaseService.fetchCases(
        queryBranch ? { branchId: queryBranch } : undefined
      );
      if (Array.isArray(liveCases) && liveCases.length > 0) {
        sourceCases = liveCases;
        source = 'pocketbase';
      }
    } catch (err: any) {
      console.error('Failed to load report from PocketBase:', err?.message || err);
    }
  }

  const filtered = sourceCases.filter((c) => {
    if (!queryBranch || queryBranch === 'all') return true;
    return c.branchId === queryBranch || (c.branchName || '').toLowerCase().includes(queryBranch.toLowerCase());
  });

  let active = 0;
  let pending = 0;
  let closed = 0;
  let archived = 0;
  let urgent = 0;
  let totalClaim = 0;
  const stages: Record<string, number> = {};
  const divisions: Record<string, number> = {};

  filtered.forEach((c) => {
    const s = (c.status || '').toLowerCase();
    const isArchived = s === 'archived' || (c.file_location || '').toLowerCase().includes('archive');
    const isClosed = s === 'closed' || s === 'concluded' || s === 'resolved' || Boolean(c.year_of_closure);

    if (isArchived) archived++;
    else if (isClosed) closed++;
    else if (s.includes('inactive') || s.includes('dormant') || s.includes('pending') || s.includes('ruling')) pending++;
    else active++;

    if ((c.priority || '').toLowerCase().includes('urgent') || (c.priority || '').toLowerCase().includes('injunction')) {
      urgent++;
    }

    totalClaim += Number(c.claimValueUGX) || 0;

    const stg = c.stage || 'Pleadings & Defense';
    stages[stg] = (stages[stg] || 0) + 1;

    const div = c.division ? c.division.replace('High Court ', '').replace('Court of Appeal / ', '') : 'General Civil';
    divisions[div] = (divisions[div] || 0) + 1;
  });

  return {
    branch_id: queryBranch || 'all',
    total_cases: filtered.length,
    active_cases: active,
    pending_cases: pending,
    closed_cases: closed,
    archived_cases: archived,
    urgent_cases: urgent,
    total_claim_value: totalClaim,
    stages,
    divisions,
    source,
  };
}

if (typeof window !== 'undefined') {
  (window as any).loadCaseReport = loadCaseReport;
}

export default loadCaseReport;
