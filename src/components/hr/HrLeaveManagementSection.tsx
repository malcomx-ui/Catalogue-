import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  XCircle,
  Clock,
  Loader2,
  BarChart3,
  Settings2,
  Download,
  Plus,
  Edit3,
  Trash2,
  AlertTriangle,
  Archive,
  Search,
  X,
  RotateCcw,
  Paperclip,
} from 'lucide-react';
import {
  calculateUgandaWorkingDays,
  type PublicHolidayConfig,
} from '../../utils/ugandaHolidays';
import {
  LEAVE_SNAPSHOTS_UPDATED_EVENT,
  archiveLeaveYearSnapshot,
  buildLeaveBalanceReport,
  deleteLeaveTypePolicy,
  doesLeaveOverlapYear,
  exportLeaveReportToCsv,
  getAvailableLeaveReportYears,
  getCurrentEatYear,
  loadLeaveYearSnapshots,
  readCachedLeaveYearSnapshots,
  saveLeaveTypePolicy,
  splitLeaveWorkingDaysByYear,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
  type SaveLeaveTypeInput,
} from '../../utils/leavePolicy';
import { formatDobDisplay } from '../../utils/dob';
import {
  formatLeaveAttachmentSize,
} from '../../lib/hrSupabase';
import { showCleanMessage } from '../../utils/notification';
import { useApp } from '../../context/AppContext';
import {
  getLeaveDisplayStatus,
  isLeaveRequester,
  LEAVE_WORKFLOW_UPDATED_EVENT,
  resolveLeaveAttachment,
} from '../../lib/leaveWorkflow';

export interface HrLeaveSectionEmployee {
  id: string;
  user_id?: string | null;
  full_name?: string;
  first_name: string;
  last_name: string;
  email: string | null;
  job_title: string | null;
  department: string | null;
  status: string;
}

export interface HrLeaveSectionRequest {
  id: string;
  employee_id: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  reason: string | null;
  status: string;
  approved_by: string | null;
  created_at?: string;
  workflow_stage?: string | null;
  rejection_reason?: string | null;
  collectionId?: string;
  collectionName?: string;
  supporting_document?: string | string[] | null;
  attachment?: string | string[] | null;
  attachment_name?: string | null;
  attachment_size?: number | null;
  attachment_url?: string | null;
  attachmentName?: string | null;
  attachmentSize?: number | null;
  attachmentUrl?: string | null;
}

export type LeaveSectionView = 'requests' | 'report' | 'policies';

export interface HrLeaveManagementSectionProps {
  employees: HrLeaveSectionEmployee[];
  leaveRequests: HrLeaveSectionRequest[];
  leaveTypes: LeaveTypePolicy[];
  configuredHolidays?: PublicHolidayConfig[];
  loading: boolean;
  updatingLeaveId: string | null;
  initialView?: LeaveSectionView;
  onOpenNewLeaveModal: (preselectedEmployeeId?: string) => void;
  onLeaveDecision: (leave: HrLeaveSectionRequest, decision: 'Approved' | 'Rejected') => void;
  onReviewLeave?: (leave: HrLeaveSectionRequest) => void;
  onLeaveTypesChanged: () => void;
}

function getStatusPillClasses(status: string): string {
  const s = (status || '').toLowerCase();
  if (s === 'approved') {
    return 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70';
  }
  if (s === 'pending') {
    return 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70';
  }
  if (s === 'rejected') {
    return 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/70';
  }
  return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700';
}

export const HrLeaveManagementSection: React.FC<HrLeaveManagementSectionProps> = ({
  employees,
  leaveRequests,
  leaveTypes,
  configuredHolidays,
  loading,
  updatingLeaveId,
  initialView,
  onOpenNewLeaveModal,
  onLeaveDecision,
  onReviewLeave,
  onLeaveTypesChanged,
}) => {
  const { currentUser } = useApp();
  const currentActor = useMemo(
    () =>
      currentUser
        ? {
            id: currentUser.id,
            userId: currentUser.id,
            employeeId: currentUser.employeeId || currentUser.employee_id || null,
            email: currentUser.email,
            name: currentUser.name,
          }
        : null,
    [currentUser]
  );
  const [workflowTick, setWorkflowTick] = useState(0);
  const currentEatYear = useMemo(() => getCurrentEatYear(), []);
  const [leaveSnapshots, setLeaveSnapshots] = useState<LeaveYearSnapshotRecord[]>(() =>
    readCachedLeaveYearSnapshots()
  );

  useEffect(() => {
    let active = true;
    const hydrateSnapshots = async (forceRefresh = false) => {
      const res = await loadLeaveYearSnapshots({ forceRefresh });
      if (active) setLeaveSnapshots(res.snapshots);
    };
    void hydrateSnapshots(false);
    const onSnapshotsChanged = () => {
      void hydrateSnapshots(true);
    };
    const onWorkflowChanged = () => {
      setWorkflowTick((v) => v + 1);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, onSnapshotsChanged);
      window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onWorkflowChanged);
    }
    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, onSnapshotsChanged);
        window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onWorkflowChanged);
      }
    };
  }, []);

  const availableYears = useMemo(
    () => getAvailableLeaveReportYears(leaveRequests, currentEatYear, leaveSnapshots),
    [leaveRequests, currentEatYear, leaveSnapshots]
  );

  const [sectionView, setSectionView] = useState<LeaveSectionView>(initialView || 'requests');

  useEffect(() => {
    if (initialView) {
      setSectionView(initialView);
    }
  }, [initialView]);

  // Requests view filters
  const [leaveStatusFilter, setLeaveStatusFilter] = useState<'ALL' | 'Pending' | 'Approved' | 'Rejected'>('ALL');
  const [requestsYearFilter, setRequestsYearFilter] = useState<number | 'ALL'>('ALL');

  // Balance report filters
  const [reportYear, setReportYear] = useState<number>(currentEatYear);
  const [reportLeaveTypeCode, setReportLeaveTypeCode] = useState<string>('ALL');
  const [reportSearch, setReportSearch] = useState<string>('');
  const [archivingSnapshot, setArchivingSnapshot] = useState<boolean>(false);

  // Leave Types & Entitlements modal state
  const [isPolicyModalOpen, setIsPolicyModalOpen] = useState<boolean>(false);
  const [editingPolicy, setEditingPolicy] = useState<LeaveTypePolicy | null>(null);
  const [savingPolicy, setSavingPolicy] = useState<boolean>(false);
  const [deletingPolicyId, setDeletingPolicyId] = useState<string | null>(null);
  const [confirmDeletePolicyId, setConfirmDeletePolicyId] = useState<string | null>(null);
  const [policyForm, setPolicyForm] = useState<{
    name: string;
    permittedDays: string;
    sortOrder: string;
    isPaid: boolean;
    resetOnDec31: boolean;
    allowCarryOver: boolean;
    maxCarryOverDays: string;
    enforceLimit: boolean;
    isActive: boolean;
    notes: string;
    aliasesText: string;
  }>({
    name: '',
    permittedDays: '14',
    sortOrder: '10',
    isPaid: true,
    resetOnDec31: true,
    allowCarryOver: false,
    maxCarryOverDays: '0',
    enforceLimit: false,
    isActive: true,
    notes: '',
    aliasesText: '',
  });

  const employeeMap = useMemo(() => {
    const map = new Map<string, HrLeaveSectionEmployee>();
    employees.forEach((e) => {
      map.set(e.id, e);
      if (e.user_id) map.set(e.user_id, e);
    });
    return map;
  }, [employees]);

  const filteredRequests = useMemo(() => {
    void workflowTick;
    return leaveRequests.filter((l) => {
      const display = getLeaveDisplayStatus(l);
      if (
        leaveStatusFilter !== 'ALL' &&
        display.statusBucket.toLowerCase() !== leaveStatusFilter.toLowerCase()
      ) {
        return false;
      }
      if (
        requestsYearFilter !== 'ALL' &&
        !doesLeaveOverlapYear(l.start_date, l.end_date, requestsYearFilter)
      ) {
        return false;
      }
      return true;
    });
  }, [leaveRequests, leaveStatusFilter, requestsYearFilter, workflowTick]);

  const reportSummary = useMemo(
    () =>
      buildLeaveBalanceReport({
        year: reportYear,
        employees,
        leaveRequests,
        leaveTypes,
        snapshots: leaveSnapshots,
        configuredHolidays,
      }),
    [reportYear, employees, leaveRequests, leaveTypes, leaveSnapshots, configuredHolidays]
  );

  const filteredReportRows = useMemo(() => {
    const q = reportSearch.trim().toLowerCase();
    return reportSummary.rows.filter((row) => {
      if (reportLeaveTypeCode !== 'ALL' && row.leaveTypeCode !== reportLeaveTypeCode) {
        return false;
      }
      if (!q) return true;
      return (
        row.employeeName.toLowerCase().includes(q) ||
        row.employeeEmail.toLowerCase().includes(q) ||
        row.department.toLowerCase().includes(q) ||
        row.leaveTypeName.toLowerCase().includes(q)
      );
    });
  }, [reportSummary.rows, reportLeaveTypeCode, reportSearch]);

  const filteredTotals = useMemo(() => {
    return filteredReportRows.reduce(
      (acc, r) => {
        acc.entitlement += r.totalEntitlement;
        acc.approved += r.approvedDays;
        acc.pending += r.pendingDays;
        acc.remaining += r.remainingDays;
        if (r.exceedsLimit) acc.overLimit += 1;
        return acc;
      },
      { entitlement: 0, approved: 0, pending: 0, remaining: 0, overLimit: 0 }
    );
  }, [filteredReportRows]);

  const openAddPolicyModal = () => {
    setEditingPolicy(null);
    setPolicyForm({
      name: '',
      permittedDays: '10',
      sortOrder: String(leaveTypes.length + 1),
      isPaid: true,
      resetOnDec31: true,
      allowCarryOver: false,
      maxCarryOverDays: '0',
      enforceLimit: false,
      isActive: true,
      notes: '',
      aliasesText: '',
    });
    setIsPolicyModalOpen(true);
  };

  const openEditPolicyModal = (policy: LeaveTypePolicy) => {
    setEditingPolicy(policy);
    setPolicyForm({
      name: policy.name,
      permittedDays: String(policy.permittedDays),
      sortOrder: String(policy.sortOrder ?? 1),
      isPaid: policy.isPaid,
      resetOnDec31: policy.resetOnDec31,
      allowCarryOver: policy.allowCarryOver,
      maxCarryOverDays: String(policy.maxCarryOverDays || 0),
      enforceLimit: policy.enforceLimit,
      isActive: policy.isActive,
      notes: policy.notes || policy.description || '',
      aliasesText: (policy.aliases || []).join(', '),
    });
    setIsPolicyModalOpen(true);
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = policyForm.name.trim();
    if (!cleanName) {
      showCleanMessage('Leave type name is required.', 'warning');
      return;
    }

    const parsedDays = Number(policyForm.permittedDays);
    if (!Number.isFinite(parsedDays) || parsedDays < 0 || parsedDays > 365) {
      showCleanMessage('Permitted days must be between 0 and 365.', 'warning');
      return;
    }

    const parsedSortOrder = Number(policyForm.sortOrder);

    setSavingPolicy(true);
    try {
      const input: SaveLeaveTypeInput = {
        id: editingPolicy?.id,
        code: editingPolicy?.code,
        name: cleanName,
        permittedDays: Math.round(parsedDays),
        sortOrder: Number.isFinite(parsedSortOrder) && parsedSortOrder >= 0 ? Math.round(parsedSortOrder) : leaveTypes.length + 1,
        isPaid: policyForm.isPaid,
        resetOnDec31: policyForm.resetOnDec31,
        allowCarryOver: policyForm.allowCarryOver,
        maxCarryOverDays: policyForm.allowCarryOver
          ? Math.max(0, Math.round(Number(policyForm.maxCarryOverDays) || 0))
          : 0,
        enforceLimit: policyForm.enforceLimit,
        isActive: policyForm.isActive,
        notes: policyForm.notes.trim(),
        description: policyForm.notes.trim(),
        aliases: policyForm.aliasesText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };

      const res = await saveLeaveTypePolicy(input);
      setIsPolicyModalOpen(false);
      onLeaveTypesChanged();
      if (res.notice) {
        showCleanMessage(`${cleanName} updated. ${res.notice}`, 'info');
      } else {
        showCleanMessage(
          `${editingPolicy ? 'Updated' : 'Created'} leave type "${cleanName}" (${input.permittedDays}d/yr).`,
          'success'
        );
      }
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleDeletePolicy = async (policy: LeaveTypePolicy) => {
    setDeletingPolicyId(policy.id);
    try {
      await deleteLeaveTypePolicy(policy.id, policy.code);
      setConfirmDeletePolicyId(null);
      onLeaveTypesChanged();
      showCleanMessage(
        `Removed leave type "${policy.name}". Available leave types and balances updated immediately.`,
        'success'
      );
    } finally {
      setDeletingPolicyId(null);
    }
  };

  const handleArchiveSnapshot = async () => {
    setArchivingSnapshot(true);
    try {
      const res = await archiveLeaveYearSnapshot(reportSummary, {
        closeYear: reportYear < currentEatYear,
      });
      const refreshed = await loadLeaveYearSnapshots({ forceRefresh: true });
      setLeaveSnapshots(refreshed.snapshots);
      showCleanMessage(
        res.persistedToPocketBase
          ? `Saved ${res.savedCount} ${reportYear} leave balance snapshot row(s) to PocketBase (${res.status}).`
          : `Saved ${res.savedCount} ${reportYear} leave balance snapshot row(s) locally for historical reference.`,
        'success'
      );
    } finally {
      setArchivingSnapshot(false);
    }
  };

  const handleExportCsv = () => {
    const label =
      reportLeaveTypeCode === 'ALL'
        ? 'All_Leave_Types'
        : leaveTypes.find((t) => t.code === reportLeaveTypeCode)?.name || reportLeaveTypeCode;
    exportLeaveReportToCsv(filteredReportRows, reportYear, label);
    showCleanMessage(`Exported ${reportYear} leave report (${filteredReportRows.length} rows).`, 'success');
  };

  return (
    <div className="space-y-4">
      {/* Sub-navigation bar inside Leave Management */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-2.5 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSectionView('requests')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
              sectionView === 'requests'
                ? 'bg-[#0070F2] text-white'
                : 'text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
            }`}
          >
            <CalendarClock className="w-3.5 h-3.5" />
            <span>Requests &amp; Approvals ({leaveRequests.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setSectionView('report')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
              sectionView === 'report'
                ? 'bg-[#0070F2] text-white'
                : 'text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>Taken vs. Remaining Report</span>
          </button>

          <button
            type="button"
            onClick={() => setSectionView('policies')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
              sectionView === 'policies'
                ? 'bg-[#0070F2] text-white'
                : 'text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
            }`}
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>Leave Types &amp; Entitlements ({leaveTypes.filter((t) => t.isActive).length})</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => onOpenNewLeaveModal()}
          disabled={employees.length === 0}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
        >
          <CalendarClock className="w-3.5 h-3.5 text-white" />
          <span>Log Leave Request</span>
        </button>
      </div>

      {/* SUB-VIEW 1: REQUESTS & APPROVALS */}
      {sectionView === 'requests' && (
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
          <div className="p-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['ALL', 'Pending', 'Approved', 'Rejected'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setLeaveStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                    leaveStatusFilter === st
                      ? 'bg-[#0070F2] text-white'
                      : 'bg-[#F5F6F7] dark:bg-[#171C22] text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#EBEEF2] dark:hover:bg-[#24394E]/40'
                  }`}
                >
                  {st === 'ALL' ? 'All Requests' : st}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 text-xs">
              <label htmlFor="hr-requests-year" className="font-semibold text-[#556B82] dark:text-[#8A9DB2]">
                Year:
              </label>
              <select
                id="hr-requests-year"
                value={requestsYearFilter}
                onChange={(e) =>
                  setRequestsYearFilter(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))
                }
                className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-2.5 py-1.5 text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 focus:outline-none focus:border-[#0070F2]"
              >
                <option value="ALL">All Years (History)</option>
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr} {yr === currentEatYear ? '(Current)' : '(Archive)'}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading leave requests...</span>
            </div>
          ) : filteredRequests.length === 0 ? (
            <div className="py-14 px-6 text-center space-y-2">
              <Clock className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                No leave requests found
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {requestsYearFilter !== 'ALL'
                  ? `No leave records match ${requestsYearFilter} with the selected status filter.`
                  : 'Submit a staff leave application to track schedules and approvals.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Employee</th>
                    <th className="py-3 px-4 font-semibold">Leave Type</th>
                    <th className="py-3 px-4 font-semibold">Period</th>
                    <th className="py-3 px-4 font-semibold">Reason</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Decision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredRequests.map((leave) => {
                    const emp = employeeMap.get(leave.employee_id);
                    const days = calculateUgandaWorkingDays(
                      leave.start_date,
                      leave.end_date,
                      configuredHolidays
                    );
                    const splitYears = splitLeaveWorkingDaysByYear(
                      leave.start_date,
                      leave.end_date,
                      configuredHolidays
                    );
                    const splitEntries = Object.entries(splitYears);
                    const isCrossYear = splitEntries.length > 1;
                    const display = getLeaveDisplayStatus(leave);
                    const isPending = display.statusBucket === 'Pending';
                    const isSelfRequest = isLeaveRequester(currentActor, {
                      ...leave,
                      employeeEmail: emp?.email || undefined,
                      employeeName: emp ? `${emp.first_name} ${emp.last_name}` : undefined,
                    });

                    return (
                      <tr
                        key={leave.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {emp ? `${emp.first_name} ${emp.last_name}` : 'Staff Member'}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {emp?.department || emp?.job_title || '—'}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 font-semibold text-slate-800 dark:text-slate-200">
                          {leave.leave_type}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          <div>
                            {formatDobDisplay(leave.start_date)} → {formatDobDisplay(leave.end_date)}
                          </div>
                          {days > 0 && (
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5">
                              <span>
                                {days} {days === 1 ? 'working day' : 'working days'}
                              </span>
                              {isCrossYear && (
                                <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-sans font-semibold">
                                  Split: {splitEntries.map(([yr, d]) => `${yr}: ${d}d`).join(' · ')}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-slate-600 dark:text-slate-300 max-w-xs">
                          <div>{leave.reason || <span className="italic text-slate-400">No notes</span>}</div>
                          {(() => {
                            const attachment = resolveLeaveAttachment(leave, display.meta);
                            if (!attachment) return null;
                            return (
                              <div className="mt-1">
                                {attachment.url ? (
                                  <a
                                    href={attachment.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                                  >
                                    <Paperclip className="w-3 h-3 shrink-0" />
                                    <span className="truncate max-w-[180px]">{attachment.name}</span>
                                    {attachment.size ? (
                                      <span className="text-slate-400 dark:text-slate-500 tabular-nums">
                                        ({formatLeaveAttachmentSize(attachment.size)})
                                      </span>
                                    ) : null}
                                  </a>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                                    <Paperclip className="w-3 h-3 shrink-0" />
                                    <span className="truncate max-w-[180px]">{attachment.name}</span>
                                    {attachment.size ? (
                                      <span className="tabular-nums">
                                        ({formatLeaveAttachmentSize(attachment.size)})
                                      </span>
                                    ) : null}
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                          {display.meta.rejectionReason && (
                            <div className="mt-1 text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                              Rejection note: {display.meta.rejectionReason}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${getStatusPillClasses(
                              display.statusBucket
                            )}`}
                          >
                            {display.badgeLabel}
                          </span>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                            {display.stageLabel}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          {isSelfRequest ? (
                            <span className="text-[11px] text-slate-400 font-medium">
                              Your Request
                            </span>
                          ) : isPending && onReviewLeave ? (
                            <button
                              type="button"
                              onClick={() => onReviewLeave(leave)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-[11px] font-semibold transition cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>{display.stage === 'level1_approved' ? 'Route / Review' : 'Review'}</span>
                            </button>
                          ) : isPending ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={updatingLeaveId === leave.id}
                                onClick={() => onLeaveDecision(leave, 'Approved')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold transition disabled:opacity-50 cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Approve</span>
                              </button>
                              <button
                                type="button"
                                disabled={updatingLeaveId === leave.id}
                                onClick={() => onLeaveDecision(leave, 'Rejected')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold transition disabled:opacity-50 cursor-pointer"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                <span>Reject</span>
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400 font-medium">Reviewed</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUB-VIEW 2: LEAVES TAKEN VS. REMAINING BALANCE REPORT (WITH PAST-YEAR RETRIEVAL) */}
      {sectionView === 'report' && (
        <div className="space-y-4">
          {/* Year context & Dec 31 Reset Banner */}
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-[#1D2D3E] dark:text-white">
                  Leaves Taken vs. Remaining Balance — {reportYear}
                </h3>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                    reportSummary.isHistoricalYear
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                      : 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/70'
                  }`}
                >
                  <RotateCcw className="w-3 h-3" />
                  {reportSummary.isHistoricalYear
                    ? reportSummary.hasArchivedSnapshots
                      ? `Archived Snapshot · Closed ${reportSummary.resetDateLabel}`
                      : `Past-Year Archive · Closed ${reportSummary.resetDateLabel}`
                    : `Active Cycle · Resets ${reportSummary.resetDateLabel}`}
                </span>
              </div>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                Cross-year spans (e.g., Dec 28 → Jan 4) are split automatically at Dec 31 / Jan 1 in EAT (Africa/Kampala). Historical leave records and year-end snapshots are permanently retained.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Report Year"
                value={reportYear}
                onChange={(e) => setReportYear(Number(e.target.value))}
                className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg px-3 py-2 text-xs font-bold text-[#1D2D3E] dark:text-white focus:outline-none focus:border-[#0070F2]"
              >
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr} {yr === currentEatYear ? '(Current Year)' : '(Past Year)'}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={handleArchiveSnapshot}
                disabled={archivingSnapshot || filteredReportRows.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] hover:bg-[#EBEEF2] dark:hover:bg-[#24394E]/40 border border-[#D9DFE6] dark:border-[#2E3742] text-xs font-semibold text-[#1D2D3E] dark:text-slate-200 transition disabled:opacity-50 cursor-pointer"
                title="Persist per-employee leave balance rows to leave_year_snapshots"
              >
                {archivingSnapshot ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
                <span>{reportYear < currentEatYear ? `Close & Archive ${reportYear}` : `Save ${reportYear} Snapshot`}</span>
              </button>

              <button
                type="button"
                onClick={handleExportCsv}
                disabled={filteredReportRows.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1D2D3E] hover:bg-[#15222E] dark:bg-[#0070F2] dark:hover:bg-[#0057D2] text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
            </div>
          </div>

          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Permitted Days ({reportYear})
              </p>
              <p className="text-2xl font-bold text-[#1D2D3E] dark:text-white tabular-nums mt-1.5">
                {filteredTotals.entitlement}
              </p>
              <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Across {filteredReportRows.length} staff-category rows
              </p>
            </div>

            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Approved Taken
              </p>
              <p className="text-2xl font-bold text-[#188918] dark:text-[#4CD964] tabular-nums mt-1.5">
                {filteredTotals.approved}
              </p>
              <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Working days deducted in {reportYear}
              </p>
            </div>

            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Pending Approval
              </p>
              <p className="text-2xl font-bold text-[#C35500] dark:text-[#FFAC4B] tabular-nums mt-1.5">
                {filteredTotals.pending}
              </p>
              <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Awaiting partner review
              </p>
            </div>

            <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Remaining Balance
              </p>
              <p className="text-2xl font-bold text-[#0070F2] dark:text-[#4DB1FF] tabular-nums mt-1.5">
                {filteredTotals.remaining}
              </p>
              <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                {filteredTotals.overLimit > 0
                  ? `${filteredTotals.overLimit} over-limit alert(s)`
                  : 'All balances within policy'}
              </p>
            </div>
          </div>

          {/* Filter Bar + Table */}
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
            <div className="p-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-4 h-4 text-[#556B82] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={reportSearch}
                  onChange={(e) => setReportSearch(e.target.value)}
                  placeholder="Filter by employee, department, or leave type..."
                  className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-xs text-[#1D2D3E] dark:text-slate-100 focus:outline-none focus:border-[#0070F2]"
                />
              </div>

              <div className="flex items-center gap-2 text-xs">
                <label htmlFor="hr-report-leave-type" className="font-semibold text-[#556B82] dark:text-[#8A9DB2]">
                  Leave Type:
                </label>
                <select
                  id="hr-report-leave-type"
                  value={reportLeaveTypeCode}
                  onChange={(e) => setReportLeaveTypeCode(e.target.value)}
                  className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg px-3 py-1.5 text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 focus:outline-none focus:border-[#0070F2]"
                >
                  <option value="ALL">All Leave Types</option>
                  {leaveTypes
                    .filter((t) => t.isActive)
                    .map((t) => (
                      <option key={t.id} value={t.code}>
                        {t.name} ({t.permittedDays}d)
                      </option>
                    ))}
                </select>
              </div>
            </div>

            {filteredReportRows.length === 0 ? (
              <div className="py-12 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No staff balance records match the selected filters for {reportYear}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-semibold">Employee</th>
                      <th className="py-3 px-4 font-semibold">Leave Type</th>
                      <th className="py-3 px-4 font-semibold text-right">Permitted</th>
                      <th className="py-3 px-4 font-semibold text-right">Approved Taken</th>
                      <th className="py-3 px-4 font-semibold text-right">Pending</th>
                      <th className="py-3 px-4 font-semibold text-right">Remaining</th>
                      <th className="py-3 px-4 font-semibold">Utilization</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredReportRows.map((row) => {
                      const barColor = row.exceedsLimit
                        ? 'bg-rose-600'
                        : row.utilizationPercent >= 80
                        ? 'bg-amber-500'
                        : 'bg-[#0070F2]';
                      return (
                        <tr
                          key={`${row.employeeId}-${row.leaveTypeCode}-${row.year}`}
                          className={`transition-colors ${
                            row.exceedsLimit
                              ? 'bg-rose-50/40 dark:bg-rose-950/15 hover:bg-rose-50/70 dark:hover:bg-rose-950/25'
                              : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900 dark:text-slate-100">
                              {row.employeeName}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {row.department}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                              <span>{row.leaveTypeName}</span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                  row.isPaid
                                    ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {row.isPaid ? 'Paid' : 'Unpaid'}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              {row.resetOnDec31
                                ? row.allowCarryOver
                                  ? 'Resets 31 Dec · Carry-over enabled'
                                  : 'Resets 31 Dec · No carry-over'
                                : 'Continuous entitlement'}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                            {row.totalEntitlement}d
                            {row.carryOverDays > 0 && (
                              <div className="text-[10px] text-blue-600 dark:text-blue-400 font-sans">
                                ({row.permittedDays} + {row.carryOverDays} c/f)
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                            {row.approvedDays}d
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-amber-700 dark:text-amber-400">
                            {row.pendingDays}d
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-bold">
                            <span
                              className={
                                row.exceedsLimit
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : row.remainingDays === 0
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-[#0070F2] dark:text-[#4DB1FF]'
                              }
                            >
                              {row.remainingDays}d
                            </span>
                            {row.exceedsLimit && (
                              <div className="inline-flex items-center gap-0.5 text-[10px] text-rose-600 dark:text-rose-400 font-sans font-semibold ml-1">
                                <AlertTriangle className="w-3 h-3" />
                                Over
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 min-w-[130px]">
                            <div className="flex items-center gap-2">
                              <div className="flex-1 h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${barColor}`}
                                  style={{ width: `${row.utilizationPercent}%` }}
                                />
                              </div>
                              <span className="text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-300 w-8 text-right">
                                {row.utilizationPercent}%
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUB-VIEW 3: CONFIGURABLE LEAVE TYPES & ENTITLEMENTS */}
      {sectionView === 'policies' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#1D2D3E] dark:text-white">
                Leave Types &amp; Entitlement Days Setup
              </h3>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Add, edit, or delete firm leave types and annual day entitlements. Updates apply immediately to leave request forms, staff balances, and <strong>31 December</strong> annual resets.
              </p>
            </div>

            <button
              type="button"
              onClick={openAddPolicyModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Leave Type</span>
            </button>
          </div>

          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Leave Type</th>
                    <th className="py-3 px-4 font-semibold text-right">Entitlement (Days / Yr)</th>
                    <th className="py-3 px-4 font-semibold">Pay Rule</th>
                    <th className="py-3 px-4 font-semibold">Dec 31 Reset &amp; Carry-Over</th>
                    <th className="py-3 px-4 font-semibold">Limit Check</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {leaveTypes.map((policy) => (
                    <tr
                      key={policy.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                          <span>{policy.name}</span>
                          <span className="font-mono text-[10px] font-medium text-slate-400">
                            #{policy.sortOrder} · {policy.code}
                          </span>
                        </div>
                        {(policy.notes || policy.description) && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 max-w-md">
                            {policy.notes || policy.description}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums font-bold text-[#0070F2] dark:text-[#4DB1FF]">
                        {policy.permittedDays} {policy.permittedDays === 1 ? 'day' : 'days'}
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                            policy.isPaid
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {policy.isPaid ? 'Paid' : 'Unpaid'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 dark:text-slate-300">
                        <div>{policy.resetOnDec31 ? 'Resets 31 Dec annually' : 'No annual reset'}</div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          {policy.allowCarryOver
                            ? policy.maxCarryOverDays > 0
                              ? `Carry-over up to ${policy.maxCarryOverDays}d`
                              : 'Carry-over allowed'
                            : 'No carry-over (forfeits unused on Dec 31)'}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                            policy.enforceLimit
                              ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                              : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {policy.enforceLimit ? 'Strict Block' : 'Warn on Exceed'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                            policy.isActive
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          {policy.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        {confirmDeletePolicyId === policy.id ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={deletingPolicyId === policy.id}
                              onClick={() => handleDeletePolicy(policy)}
                              className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                            >
                              {deletingPolicyId === policy.id ? 'Removing...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePolicyId(null)}
                              className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openEditPolicyModal(policy)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              title="Edit leave type & entitlement days"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span className="text-[11px] font-medium">Edit</span>
                            </button>
                            <button
                              type="button"
                              disabled={deletingPolicyId === policy.id}
                              onClick={() => setConfirmDeletePolicyId(policy.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50 cursor-pointer"
                              title="Delete leave type"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span className="text-[11px] font-medium">Delete</span>
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: ADD / EDIT LEAVE TYPE POLICY */}
      {isPolicyModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setIsPolicyModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  {editingPolicy ? `Edit "${editingPolicy.name}" Rules` : 'Create Leave Type'}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Configure permitted working days per calendar year and Dec 31 reset policy.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsPolicyModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSavePolicy} className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Leave Type Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={policyForm.name}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="e.g., Annual Leave, Sabbatical Leave"
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Entitlement Days / Yr <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    required
                    value={policyForm.permittedDays}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, permittedDays: e.target.value }))}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Sort Order
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={999}
                    value={policyForm.sortOrder}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, sortOrder: e.target.value }))}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800 rounded-xl p-3.5">
                <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={policyForm.isPaid}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, isPaid: e.target.checked }))}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Paid Leave</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={policyForm.resetOnDec31}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, resetOnDec31: e.target.checked }))}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Reset Balance on Dec 31</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={policyForm.allowCarryOver}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, allowCarryOver: e.target.checked }))}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Allow Carry-Over Days</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={policyForm.enforceLimit}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, enforceLimit: e.target.checked }))}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Block Requests Exceeding Limit</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700 dark:text-slate-200 sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={policyForm.isActive}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, isActive: e.target.checked }))}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Active (selectable in leave request forms)</span>
                </label>
              </div>

              {policyForm.allowCarryOver && (
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Max Carry-Over Days (0 = uncapped)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={policyForm.maxCarryOverDays}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, maxCarryOverDays: e.target.value }))}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Policy Notes
                </label>
                <textarea
                  rows={2}
                  value={policyForm.notes}
                  onChange={(e) => setPolicyForm((p) => ({ ...p, notes: e.target.value }))}
                  placeholder="Optional HR rule notes (e.g., medical certificate required for >2 days)..."
                  className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsPolicyModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPolicy}
                  className="px-5 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white font-semibold disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {savingPolicy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{editingPolicy ? 'Save Rules' : 'Create Leave Type'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
