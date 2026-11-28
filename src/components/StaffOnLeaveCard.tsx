import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { CalendarOff, ArrowRight, Loader2, RefreshCw, Plus } from 'lucide-react';
import { safePbGetFullList } from '../lib/pocketbase';
import { STAFF_EMPLOYEES_UPDATED_EVENT } from '../lib/staffEmployeeLink';
import { loadUnifiedDirectory } from '../lib/staffDirectory';
import { resolveRoleDisplayTitle } from '../types';
import { getNextWorkingReturnDate } from '../utils/ugandaHolidays';
import { useApp } from '../context/AppContext';

const STAFF_ON_LEAVE_SNAPSHOT_KEY = 'mk_staff_on_leave_snapshot_v1';

function readLeaveSnapshot(): StaffOnLeaveRecord[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(STAFF_ON_LEAVE_SNAPSHOT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

function writeLeaveSnapshot(items: StaffOnLeaveRecord[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(
      STAFF_ON_LEAVE_SNAPSHOT_KEY,
      JSON.stringify({ savedAt: Date.now(), items })
    );
  } catch {
    // ignore storage quota errors
  }
}

export interface StaffOnLeaveRecord {
  id: string;
  employeeName: string;
  roleTitle: string;
  branchName: string;
  leaveType: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  returnDate: string | null; // YYYY-MM-DD (next working day)
  isCurrentlyAway: boolean;
  daysUntilReturn: number | null;
  daysUntilStart: number | null;
}

interface StaffOnLeaveCardProps {
  searchQuery?: string;
  refreshKey?: number;
  canOpenHrModule?: boolean;
  onOpenHrModule?: () => void;
  onRequestLeave?: () => void;
}

const LOCAL_LEAVES_STORAGE_KEYS = [
  'mk_staff_leave_requests_v1',
  'mk_clio_quick_leave_requests_v1',
];

export const LEAVE_STATUS_CHANGED_EVENT = 'mk_leave_status_changed';

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseIsoToMidnight(iso?: string | null): Date | null {
  if (!iso) return null;
  const clean = String(iso).trim().slice(0, 10);
  const parts = clean.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null;
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function diffCalendarDays(fromIso: string, toIso: string): number | null {
  const from = parseIsoToMidnight(fromIso);
  const to = parseIsoToMidnight(toIso);
  if (!from || !to) return null;
  return Math.round((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24));
}

function formatReadableDate(iso?: string | null): string {
  const dt = parseIsoToMidnight(iso);
  if (!dt) return 'TBD';
  return dt.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function getInitials(name?: string | null): string {
  const cleaned = String(name || '').trim();
  if (!cleaned) return 'MK';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

function isApprovedLeaveStatus(status?: string | null): boolean {
  const s = String(status || '').trim().toLowerCase();
  return s === 'approved' || s === 'active' || s === 'on leave';
}

export const StaffOnLeaveCard: React.FC<StaffOnLeaveCardProps> = ({
  searchQuery = '',
  refreshKey = 0,
  canOpenHrModule = false,
  onOpenHrModule,
  onRequestLeave,
}) => {
  const { availableUsers, branches } = useApp();
  const [records, setRecords] = useState<StaffOnLeaveRecord[]>(() => readLeaveSnapshot());
  const [loading, setLoading] = useState<boolean>(() => readLeaveSnapshot().length === 0);
  const availableUsersRef = useRef(availableUsers);
  const branchesRef = useRef(branches);
  availableUsersRef.current = availableUsers;
  branchesRef.current = branches;

  const loadFirmWideLeaves = useCallback(async (forceRefresh: boolean = false) => {
    setLoading((prev) => (prev || forceRefresh ? true : prev));
    try {
      const todayIso = getTodayIso();

      const [leavesRes, unifiedStaff] = await Promise.all([
        safePbGetFullList<any>('leave_requests', {
          sort: '-created',
          pageSize: 100,
          cacheTtlMs: 45000,
          skipCache: forceRefresh,
        }),
        loadUnifiedDirectory({
          forceRefresh,
          reconcile: false,
          fallbackUsers: availableUsersRef.current,
        }),
      ]);

      // Build unified lookup maps for staff metadata (firm-wide across all branches)
      const branchMap = new Map<string, string>();
      (branchesRef.current || []).forEach((b) => {
        if (b?.id && b?.name) branchMap.set(b.id.toLowerCase(), b.name);
      });

      const userById = new Map<string, { name: string; role: string; rawRole?: string | null; rawRoleId?: string | null; branch: string }>();
      const userByEmail = new Map<string, { name: string; role: string; rawRole?: string | null; rawRoleId?: string | null; branch: string }>();

      (availableUsersRef.current || []).forEach((u) => {
        const entry = {
          name: u.name || u.email || 'Firm Staff',
          role: resolveRoleDisplayTitle(u.role, u.roleTitle, u.roleId, 'Firm Staff'),
          rawRole: u.role,
          rawRoleId: u.roleId,
          branch:
            u.branchName ||
            (u.branchId ? branchMap.get(u.branchId.toLowerCase()) : '') ||
            'Firm-Wide',
        };
        if (u.id) userById.set(String(u.id).trim().toLowerCase(), entry);
        if (u.email) userByEmail.set(String(u.email).trim().toLowerCase(), entry);
      });

      const empById = new Map<
        string,
        { name: string; role: string; branch: string; status: string }
      >();

      unifiedStaff.forEach((m) => {
        const entry = {
          name: m.fullName || m.email || 'Firm Staff',
          role: m.roleTitle || m.jobTitle || 'Legal Staff',
          branch: m.branchName || m.department || 'Firm-Wide',
          status: String(m.status || '').trim(),
        };
        if (m.employeeId) empById.set(m.employeeId.trim().toLowerCase(), entry);
        if (m.id) empById.set(m.id.trim().toLowerCase(), entry);
        if (m.userId) userById.set(m.userId.trim().toLowerCase(), entry);
        if (m.email) userByEmail.set(m.email.trim().toLowerCase(), entry);
      });

      const resolveStaffMeta = (
        employeeId?: string | null,
        employeeEmail?: string | null,
        fallbackName?: string | null,
        fallbackBranch?: string | null
      ) => {
        const idKey = String(employeeId || '').trim().toLowerCase();
        const emailKey = String(employeeEmail || '').trim().toLowerCase();
        const fromEmp = idKey ? empById.get(idKey) : undefined;
        const fromUser =
          (idKey ? userById.get(idKey) : undefined) ||
          (emailKey ? userByEmail.get(emailKey) : undefined);
        const meta = fromEmp || fromUser;
        return {
          name: meta?.name || String(fallbackName || '').trim() || 'Firm Staff',
          role: meta?.role || 'Firm Staff',
          branch:
            (fallbackBranch && String(fallbackBranch).trim()) ||
            meta?.branch ||
            'Firm-Wide',
        };
      };

      const seenKeys = new Set<string>();
      const collected: StaffOnLeaveRecord[] = [];
      const activeEmployeeIds = new Set<string>();

      const ingestLeaveRow = (row: Record<string, any>) => {
        if (!isApprovedLeaveStatus(row.status)) return;
        const startIso = String(row.start_date || row.startDate || '').trim().slice(0, 10);
        const endIso = String(row.end_date || row.endDate || '').trim().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) {
          return;
        }

        // Include every approved leave that has not yet ended (both currently away and approved upcoming)
        if (endIso < todayIso) return;

        const isCurrentlyAway = startIso <= todayIso && endIso >= todayIso;
        const daysUntilStart = diffCalendarDays(todayIso, startIso);

        const employeeId = row.employee_id || row.employeeId || null;
        const employeeEmail = row.employee_email || row.employeeEmail || null;
        const fallbackName = row.employee_name || row.employeeName || null;
        const fallbackBranch = row.branch_name || row.branchName || null;
        const leaveTypeRaw = row.leave_type || row.leaveType || 'Leave';

        const meta = resolveStaffMeta(employeeId, employeeEmail, fallbackName, fallbackBranch);
        const dedupeKey = `${String(employeeId || meta.name).toLowerCase()}|${startIso}|${endIso}`;
        if (seenKeys.has(dedupeKey)) return;
        seenKeys.add(dedupeKey);

        if (isCurrentlyAway && employeeId) {
          activeEmployeeIds.add(String(employeeId).trim().toLowerCase());
        }

        const returnDate = getNextWorkingReturnDate(endIso);
        const daysUntilReturn = returnDate ? diffCalendarDays(todayIso, returnDate) : null;

        collected.push({
          id: String(row.id || dedupeKey),
          employeeName: meta.name,
          roleTitle: meta.role,
          branchName: meta.branch,
          leaveType: String(leaveTypeRaw).trim(),
          startDate: startIso,
          endDate: endIso,
          returnDate,
          isCurrentlyAway,
          daysUntilReturn,
          daysUntilStart,
        });
      };

      // 1. Live Supabase `leave_requests` (firm-wide)
      if (!leavesRes.error && Array.isArray(leavesRes.data)) {
        leavesRes.data.forEach((lr: any) => ingestLeaveRow(lr));
      }

      // 2. Merge any approved local records (fallback / offline sync)
      if (typeof window !== 'undefined') {
        LOCAL_LEAVES_STORAGE_KEYS.forEach((storageKey) => {
          try {
            const raw = window.localStorage.getItem(storageKey);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return;
            parsed.forEach((item: any) => ingestLeaveRow(item));
          } catch {
            // ignore storage parse issues
          }
        });
      }

      // 3. Also include HR `employees` explicitly marked status = 'On Leave' without an active leave_requests row
      empById.forEach((emp, empId) => {
        if (emp.status.toLowerCase() === 'on leave' && !activeEmployeeIds.has(empId)) {
          const alreadyByName = collected.some(
            (r) => r.isCurrentlyAway && r.employeeName.toLowerCase() === emp.name.toLowerCase()
          );
          if (!alreadyByName) {
            collected.push({
              id: `emp-on-leave-${empId}`,
              employeeName: emp.name,
              roleTitle: emp.role,
              branchName: emp.branch,
              leaveType: 'On Leave',
              startDate: todayIso,
              endDate: '',
              returnDate: null,
              isCurrentlyAway: true,
              daysUntilReturn: null,
              daysUntilStart: 0,
            });
          }
        }
      });

      // Sort: currently away first (soonest return date first), then upcoming approved (soonest start date first)
      collected.sort((a, b) => {
        if (a.isCurrentlyAway !== b.isCurrentlyAway) {
          return a.isCurrentlyAway ? -1 : 1;
        }
        if (a.isCurrentlyAway) {
          return (a.returnDate || '9999-12-31').localeCompare(b.returnDate || '9999-12-31');
        }
        return a.startDate.localeCompare(b.startDate);
      });

      setRecords(collected);
      writeLeaveSnapshot(collected);
    } catch {
      // keep hydrated snapshot if network temporarily unavailable
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFirmWideLeaves(refreshKey > 0);
  }, [loadFirmWideLeaves, refreshKey]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleLeaveChange = () => {
      void loadFirmWideLeaves(true);
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key && LOCAL_LEAVES_STORAGE_KEYS.includes(event.key)) {
        void loadFirmWideLeaves(false);
      }
    };
    window.addEventListener(LEAVE_STATUS_CHANGED_EVENT, handleLeaveChange);
    window.addEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleLeaveChange);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(LEAVE_STATUS_CHANGED_EVENT, handleLeaveChange);
      window.removeEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleLeaveChange);
      window.removeEventListener('storage', handleStorage);
    };
  }, [loadFirmWideLeaves]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return records;
    return records.filter((r) =>
      `${r.employeeName} ${r.roleTitle} ${r.branchName} ${r.leaveType}`
        .toLowerCase()
        .includes(q)
    );
  }, [records, searchQuery]);

  const currentlyAway = useMemo(
    () => filteredRecords.filter((r) => r.isCurrentlyAway),
    [filteredRecords]
  );

  const upcomingApproved = useMemo(
    () => filteredRecords.filter((r) => !r.isCurrentlyAway),
    [filteredRecords]
  );

  const totalApprovedCount = currentlyAway.length + upcomingApproved.length;

  const renderLeaveItem = (rec: StaffOnLeaveRecord) => (
    <div
      key={rec.id}
      className="px-4 py-3 hover:bg-[#EBF5FF]/60 dark:hover:bg-[#0070F2]/12 transition-colors duration-150 flex items-start gap-2.5"
    >
      <div className="w-8 h-8 rounded-md bg-[#1B2A38] dark:bg-[#0070F2] text-white text-[11px] font-display font-bold flex items-center justify-center shrink-0 mt-0.5">
        {getInitials(rec.employeeName)}
      </div>

      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-bold text-[#1D2D3E] dark:text-white truncate">
              {rec.employeeName}
            </p>
            <p className="text-[11px] font-medium text-[#556B82] dark:text-slate-300 truncate">
              {rec.leaveType}
              {rec.branchName && rec.branchName !== 'Firm-Wide' ? (
                <span className="text-[#556B82]/80 dark:text-slate-500 font-normal">
                  {' '}
                  · {rec.branchName}
                </span>
              ) : null}
            </p>
          </div>
          <span
            className={`text-[10px] font-semibold shrink-0 tabular-nums mt-0.5 ${
              rec.isCurrentlyAway
                ? 'text-[#C35500] dark:text-amber-300'
                : 'text-[#188918] dark:text-emerald-400'
            }`}
          >
            {rec.isCurrentlyAway ? 'On Leave' : 'Approved'}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[#E5E8EC] dark:border-[#2E3742] tabular-nums">
          <div>
            <p className="text-[9px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-slate-500">
              From Date
            </p>
            <p className="text-[11px] font-semibold text-[#1D2D3E] dark:text-slate-200">
              {formatReadableDate(rec.startDate)}
            </p>
          </div>
          <div>
            <p className="text-[9px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-slate-500">
              Return Date
            </p>
            <p className="text-[11px] font-semibold text-[#0064D9] dark:text-[#4DB1FF]">
              {formatReadableDate(rec.returnDate)}
            </p>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_3px_rgba(29,45,62,0.04)] overflow-hidden">
      {/* Header */}
      <div className="px-5 py-3.5 border-b border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/80 dark:bg-[#242C35] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <CalendarOff className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
          <div className="min-w-0">
            <h2 className="font-display text-sm font-bold text-[#1D2D3E] dark:text-white tracking-tight truncate">
              Staff on Leave
            </h2>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] font-semibold text-[#556B82] dark:text-slate-400 tabular-nums whitespace-nowrap">
            Firm-Wide · {totalApprovedCount}
          </span>
          <button
            type="button"
            onClick={() => void loadFirmWideLeaves()}
            disabled={loading}
            title="Refresh firm-wide leave status"
            aria-label="Refresh firm-wide leave status"
            className="p-1 rounded-md text-[#556B82] hover:text-[#0070F2] hover:bg-[#EBF5FF] dark:hover:bg-slate-800 dark:hover:text-[#4DB1FF] transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Body */}
      {loading && records.length === 0 ? (
        <div className="px-4 py-6 flex items-center justify-center gap-2 text-xs text-[#556B82] dark:text-slate-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0070F2] dark:text-[#4DB1FF]" />
          <span>Checking firm-wide leave registry...</span>
        </div>
      ) : totalApprovedCount === 0 ? (
        <div className="px-4 py-5 text-center space-y-1">
          <p className="text-xs font-semibold text-[#1D2D3E] dark:text-slate-100">
            All firm staff are currently on duty
          </p>
          <p className="text-[11px] text-[#556B82] dark:text-slate-400">
            Approved staff leaves will appear here with leave type, from date, and return date.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] max-h-96 overflow-y-auto">
          {currentlyAway.map((rec) => renderLeaveItem(rec))}

          {upcomingApproved.length > 0 && (
            <div className="bg-[#F5F6F7]/70 dark:bg-[#242C35]/50">
              {currentlyAway.length > 0 && (
                <div className="px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-slate-500 border-b border-[#E5E8EC] dark:border-[#2E3742]">
                  Upcoming Approved Leave
                </div>
              )}
              <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
                {upcomingApproved.map((rec) => renderLeaveItem(rec))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Footer Action */}
      {canOpenHrModule && onOpenHrModule ? (
        <button
          type="button"
          onClick={onOpenHrModule}
          className="group w-full px-4 py-2.5 border-t border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/80 dark:bg-[#242C35] hover:bg-[#0070F2] hover:text-white dark:hover:bg-[#0070F2] text-xs font-semibold text-[#0070F2] dark:text-[#4DB1FF] flex items-center justify-between transition-all duration-150 cursor-pointer"
        >
          <span>Open HR &amp; Leave Registry</span>
          <ArrowRight className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
        </button>
      ) : onRequestLeave ? (
        <button
          type="button"
          onClick={onRequestLeave}
          className="group w-full px-4 py-2.5 border-t border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7]/80 dark:bg-[#242C35] hover:bg-[#0070F2] hover:text-white dark:hover:bg-[#0070F2] text-xs font-semibold text-[#0070F2] dark:text-[#4DB1FF] flex items-center justify-between transition-all duration-150 cursor-pointer"
        >
          <span>Request Leave</span>
          <Plus className="w-3.5 h-3.5 transition-colors duration-150" />
        </button>
      ) : null}
    </div>
  );
};

export default StaffOnLeaveCard;
