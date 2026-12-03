import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Trash2,
  Pencil,
  Send,
  CheckCircle2,
  Clock,
  AlertCircle,
  Loader2,
  UserCheck,
  User,
} from 'lucide-react';
import { pb } from '../../lib/pocketbase';
import { resolveCanonicalBranchMeta } from '../../lib/branchRegistry';
import {
  FEE_NOTE_STATUS_OPTIONS,
  REQUISITION_SETTINGS_UPDATED_EVENT,
  type ApproverDirectoryCandidate,
  type CreateCashRequisitionInput,
  type FeeNoteStatus,
  type RequisitionBudgetRow,
  createBudgetRow,
  cloneBudgetRow,
  removeBudgetRowSafely,
  computeBudgetRowsTotal,
  validateERequisitionInput,
  formatRequisitionMoney,
  getEligibleRequisitionApprovers,
  resolveRequisitionApprovalPath,
  fetchPocketBaseUsersForApproval,
  getConfiguredRequisitionStandardItems,
  sanitizeRequisitionStandardItems,
} from '../../lib/cashRequisitionStore';

export interface MkERequisitionFormProps {
  requesterName: string;
  requesterRole: string;
  requesterId?: string;
  requesterEmail?: string;
  branchId?: string;
  branch: string;
  directoryUsers?: ApproverDirectoryCandidate[];
  standardItems?: string[];
  onSubmit: (input: CreateCashRequisitionInput) => Promise<boolean> | boolean;
  onCancel?: () => void;
  submitLabel?: string;
  compact?: boolean;
}

interface EditableBudgetRow {
  id: string;
  content: string;
  standardItems: string;
  amount: string;
}

function makeEmptyRow(): EditableBudgetRow {
  const base = createBudgetRow();
  return {
    id: base.id,
    content: '',
    standardItems: '',
    amount: '',
  };
}

export default function MkERequisitionForm({
  requesterName,
  requesterRole,
  requesterId,
  requesterEmail,
  branchId,
  branch,
  directoryUsers,
  standardItems,
  onSubmit,
  onCancel,
  submitLabel = 'Submit',
  compact = false,
}: MkERequisitionFormProps) {
  const [activityName, setActivityName] = useState('');
  const [activityInfo, setActivityInfo] = useState('');
  // Always starts unselected on new forms; never silently pre-select a default
  const [feeNoteStatus, setFeeNoteStatus] = useState<FeeNoteStatus | ''>('');
  const [budgetRows, setBudgetRows] = useState<EditableBudgetRow[]>(() => [makeEmptyRow()]);
  const [activeBudgetRowId, setActiveBudgetRowId] = useState<string>('');
  const [dateRequired, setDateRequired] = useState('');
  const [selectedApproverId, setSelectedApproverId] = useState('');
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pbUsers, setPbUsers] = useState<ApproverDirectoryCandidate[]>(directoryUsers || []);
  const [sharedStandardItems, setSharedStandardItems] = useState<string[]>(() =>
    getConfiguredRequisitionStandardItems()
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleSettingsUpdate = () => {
      setSharedStandardItems(getConfiguredRequisitionStandardItems());
    };
    window.addEventListener(REQUISITION_SETTINGS_UPDATED_EVENT, handleSettingsUpdate);
    return () => {
      window.removeEventListener(REQUISITION_SETTINGS_UPDATED_EVENT, handleSettingsUpdate);
    };
  }, []);

  const activeStandardItems = useMemo(
    () =>
      Array.isArray(standardItems) && standardItems.length > 0
        ? sanitizeRequisitionStandardItems(standardItems)
        : sharedStandardItems,
    [standardItems, sharedStandardItems]
  );

  // Load PocketBase `users` records (with profile/directory fallback) for direct approver selection
  useEffect(() => {
    let active = true;
    const baseList = Array.isArray(directoryUsers) ? directoryUsers : [];
    if (baseList.length > 0) {
      setPbUsers(baseList);
    }
    fetchPocketBaseUsersForApproval().then((list) => {
      if (!active) return;
      if (list.length > baseList.length) {
        setPbUsers(list);
      } else if (baseList.length === 0 && list.length > 0) {
        setPbUsers(list);
      }
    });
    return () => {
      active = false;
    };
  }, [directoryUsers]);

  // Attach signed-in PocketBase user and canonical branch context (branch_id, branch_name)
  const authRecord = pb.authStore.record as Record<string, any> | null;
  const resolvedRequesterId = String(authRecord?.id || requesterId || '').trim() || undefined;
  const resolvedRequesterEmail =
    String(authRecord?.email || requesterEmail || '').trim().toLowerCase() || undefined;
  const resolvedRequesterName = String(
    requesterName || authRecord?.name || authRecord?.full_name || 'Firm Staff'
  ).trim();

  const branchMeta = useMemo(
    () =>
      resolveCanonicalBranchMeta(
        branchId || authRecord?.branch_id,
        branch || authRecord?.branch_name
      ),
    [branchId, branch, authRecord?.branch_id, authRecord?.branch_name]
  );

  const eligibleApprovers = useMemo(
    () =>
      getEligibleRequisitionApprovers({
        requesterId: resolvedRequesterId,
        requesterEmail: resolvedRequesterEmail,
        users: pbUsers,
      }),
    [resolvedRequesterId, resolvedRequesterEmail, pbUsers]
  );

  useEffect(() => {
    if (selectedApproverId && !eligibleApprovers.some((opt) => opt.id === selectedApproverId)) {
      setSelectedApproverId('');
    }
  }, [eligibleApprovers, selectedApproverId]);

  const validation = useMemo(
    () =>
      validateERequisitionInput({
        activityName,
        feeNoteStatus,
        dateRequired,
        budgetDetails: budgetRows,
      }),
    [activityName, feeNoteStatus, dateRequired, budgetRows]
  );

  const isApplicationDetailsComplete = Boolean(
    !validation.errors.activityName && !validation.errors.feeNoteStatus
  );
  const totalAmount = useMemo(() => computeBudgetRowsTotal(budgetRows), [budgetRows]);
  const requiresApproverSelection = eligibleApprovers.length > 0;
  const approverMissing = requiresApproverSelection && !selectedApproverId;
  const missingLabelsWithApprover = useMemo(
    () =>
      approverMissing
        ? [...validation.missingLabels, 'Approver']
        : validation.missingLabels,
    [approverMissing, validation.missingLabels]
  );
  const isReadyForApproval = validation.valid && !approverMissing;

  const approvalPath = useMemo(
    () =>
      resolveRequisitionApprovalPath({
        requesterId: resolvedRequesterId,
        requesterEmail: resolvedRequesterEmail,
        branchId: branchMeta.id,
        branchName: branchMeta.name,
        users: pbUsers,
        selectedApproverId: selectedApproverId || undefined,
      }),
    [
      resolvedRequesterId,
      resolvedRequesterEmail,
      branchMeta.id,
      branchMeta.name,
      pbUsers,
      selectedApproverId,
    ]
  );

  const effectiveActiveBudgetRowId = useMemo(() => {
    if (activeBudgetRowId && budgetRows.some((r) => r.id === activeBudgetRowId)) {
      return activeBudgetRowId;
    }
    return budgetRows[budgetRows.length - 1]?.id || '';
  }, [activeBudgetRowId, budgetRows]);

  const handleRowChange = (
    rowId: string,
    field: 'content' | 'standardItems' | 'amount',
    value: string
  ) => {
    setBudgetRows((prev) =>
      prev.map((row) => (row.id === rowId ? { ...row, [field]: value } : row))
    );
    if (submitError) setSubmitError(null);
  };

  const handleAddRow = () => {
    const nextRow = makeEmptyRow();
    setBudgetRows((prev) => [...prev, nextRow]);
    setActiveBudgetRowId(nextRow.id);
  };

  const handleCopyRow = (rowId: string) => {
    const asNumeric: RequisitionBudgetRow[] = budgetRows.map((r) => ({
      id: r.id,
      content: r.content,
      standardItems: r.standardItems,
      amount: Number(String(r.amount).replace(/,/g, '')) || 0,
    }));
    const sourceIdx = budgetRows.findIndex((r) => r.id === rowId);
    if (sourceIdx === -1) return;
    const source = budgetRows[sourceIdx];
    const clonedNumeric = cloneBudgetRow(asNumeric, rowId);
    const inserted = clonedNumeric[sourceIdx + 1];
    if (!inserted) return;
    const next = [...budgetRows];
    next.splice(sourceIdx + 1, 0, {
      id: inserted.id,
      content: source.content,
      standardItems: source.standardItems,
      amount: source.amount,
    });
    setBudgetRows(next);
    setActiveBudgetRowId(inserted.id);
  };

  const handleDeleteRow = (rowId: string) => {
    if (budgetRows.length <= 1) return;
    const asNumeric: RequisitionBudgetRow[] = budgetRows.map((r) => ({
      id: r.id,
      content: r.content,
      standardItems: r.standardItems,
      amount: Number(String(r.amount).replace(/,/g, '')) || 0,
    }));
    const keptIds = new Set(removeBudgetRowSafely(asNumeric, rowId).map((r) => r.id));
    const next = budgetRows.filter((r) => keptIds.has(r.id));
    if (next.length === 0) return;
    setBudgetRows(next);
    if (effectiveActiveBudgetRowId === rowId) {
      setActiveBudgetRowId(next[next.length - 1].id);
    }
  };

  const resetForm = () => {
    const freshRow = makeEmptyRow();
    setActivityName('');
    setActivityInfo('');
    setFeeNoteStatus('');
    setBudgetRows([freshRow]);
    setActiveBudgetRowId(freshRow.id);
    setDateRequired('');
    setSelectedApproverId('');
    setAttemptedSubmit(false);
    setSubmitError(null);
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAttemptedSubmit(true);
    setSubmitError(null);

    if (!validation.valid || approverMissing) {
      const firstInvalidBudgetRow = budgetRows.find((r) => Boolean(validation.errors.rowAmounts[r.id]));
      if (
        firstInvalidBudgetRow &&
        !validation.errors.rowAmounts[effectiveActiveBudgetRowId]
      ) {
        setActiveBudgetRowId(firstInvalidBudgetRow.id);
      }
      setSubmitError(
        approverMissing && validation.valid
          ? 'Please select an approver.'
          : 'Complete all required fields with Amount in UGX > 0.'
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const payload: CreateCashRequisitionInput = {
        activityName: activityName.trim(),
        activityInfo: activityInfo.trim(),
        feeNoteStatus: feeNoteStatus as FeeNoteStatus,
        dateRequired: dateRequired.trim(),
        budgetDetails: budgetRows.map((row) => ({
          id: row.id,
          content: row.content.trim(),
          standardItems: row.standardItems.trim(),
          amount: Number(String(row.amount).replace(/,/g, '').trim()),
        })),
        purpose: activityName.trim(),
        amount: totalAmount,
        currency: 'UGX',
        branchId: branchMeta.id,
        branchName: branchMeta.name,
        branch: branchMeta.name,
        requesterId: resolvedRequesterId,
        requesterEmail: resolvedRequesterEmail,
        requesterName: resolvedRequesterName,
        requesterRole,
        assignedApproverId: approvalPath.primaryApproverId,
        assignedApproverName: approvalPath.primaryApproverName,
        assignedApproverEmail: approvalPath.primaryApproverEmail,
        assignedApproverRole: approvalPath.primaryApproverRole,
        ccPartnerId: approvalPath.ccPartnerId,
        ccPartnerName: approvalPath.ccPartnerName,
        ccPartnerEmail: approvalPath.ccPartnerEmail,
        notifiedRecipients: approvalPath.notifiedRecipients,
      };

      const ok = await onSubmit(payload);
      if (ok) {
        resetForm();
      }
    } catch (err: any) {
      setSubmitError(err?.message || 'Unable to submit eRequisition.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const inputBaseClass =
    'w-full min-w-0 max-w-full min-h-[40px] px-3.5 py-2 rounded-lg border bg-white dark:bg-[#171C22] text-sm text-[#15222E] dark:text-[#EAECEE] placeholder:text-[#94A3B8] hover:border-[#94A3B8] dark:hover:border-[#4B5B6E] focus:outline-none focus:ring-2 focus:ring-[#3370FF]/20 focus:border-[#3370FF] transition-colors';

  return (
    <form
      onSubmit={handleFormSubmit}
      noValidate
      className="@container w-full min-w-0 rounded-xl border border-[#E2E8F0] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] overflow-hidden shadow-[0_1px_3px_rgba(15,23,42,0.05)]"
    >
      {/* Header */}
      <div
        className={`px-4 @sm:px-6 py-3.5 @sm:py-4 border-b border-[#EDF1F5] dark:border-[#2A333E] bg-[#FAFBFC] dark:bg-[#181D24] flex flex-col @sm:flex-row @sm:items-center justify-between gap-2 @sm:gap-4 ${
          compact ? 'pr-11 @sm:pr-12' : ''
        }`}
      >
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-[#0F172A] dark:text-white leading-snug">
            MK eRequisition
          </h2>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
            Used for requesting activity funds
          </p>
        </div>
        <div className="min-w-0 text-left @sm:text-right text-xs text-[#64748B] dark:text-[#94A3B8] leading-snug">
          <div className="font-medium text-[#1E293B] dark:text-[#EAECEE] truncate">
            {resolvedRequesterName}
          </div>
          <div className="truncate">
            {branchMeta.name} ({branchMeta.id})
          </div>
        </div>
      </div>

      <div
        className={
          compact
            ? 'p-4 @sm:p-5 space-y-5 @sm:space-y-6'
            : 'p-4 @sm:p-6 space-y-6 @sm:space-y-7'
        }
      >
        {/* 1. Application Details */}
        <section className="space-y-4">
          <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-[#0F172A] dark:text-white">
            Application Details
          </h3>

          <div className="grid grid-cols-1 gap-4">
            <div className="min-w-0">
              <label
                htmlFor="mk-req-activity-name"
                className="block text-[13px] font-medium text-[#334155] dark:text-[#E2E8F0] mb-1.5"
              >
                <span className="text-[#DC2626] mr-1">*</span>Activity name
              </label>
              <input
                id="mk-req-activity-name"
                type="text"
                required
                value={activityName}
                onChange={(e) => {
                  setActivityName(e.target.value);
                  if (submitError) setSubmitError(null);
                }}
                placeholder="Please enter"
                className={`${inputBaseClass} ${
                  attemptedSubmit && validation.errors.activityName
                    ? 'border-[#DC2626] dark:border-rose-500'
                    : 'border-[#D5DDE6] dark:border-[#374350]'
                }`}
              />
              {attemptedSubmit && validation.errors.activityName && (
                <p className="mt-1.5 text-xs text-[#DC2626] dark:text-rose-400">
                  {validation.errors.activityName}
                </p>
              )}
            </div>

            <div className="min-w-0">
              <label
                htmlFor="mk-req-activity-info"
                className="block text-[13px] font-medium text-[#334155] dark:text-[#E2E8F0] mb-1.5"
              >
                Activity info
              </label>
              <textarea
                id="mk-req-activity-info"
                rows={2}
                value={activityInfo}
                onChange={(e) => setActivityInfo(e.target.value)}
                placeholder="Please enter"
                className={`${inputBaseClass} min-h-[76px] py-2.5 border-[#D5DDE6] dark:border-[#374350] resize-y`}
              />
            </div>

            <div className="min-w-0 @md:max-w-[calc(50%-0.5rem)]">
              <label
                htmlFor="mk-req-fee-note-status"
                className="block text-[13px] font-medium text-[#334155] dark:text-[#E2E8F0] mb-1.5"
              >
                <span className="text-[#DC2626] mr-1">*</span>Fee note Status
              </label>
              <select
                id="mk-req-fee-note-status"
                required
                value={feeNoteStatus}
                onChange={(e) => {
                  setFeeNoteStatus(e.target.value as FeeNoteStatus | '');
                  if (submitError) setSubmitError(null);
                }}
                className={`${inputBaseClass} ${
                  attemptedSubmit && validation.errors.feeNoteStatus
                    ? 'border-[#DC2626] dark:border-rose-500'
                    : 'border-[#D5DDE6] dark:border-[#374350]'
                }`}
              >
                <option value="">Please select</option>
                {FEE_NOTE_STATUS_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
              {attemptedSubmit && validation.errors.feeNoteStatus && (
                <p className="mt-1.5 text-xs text-[#DC2626] dark:text-rose-400">
                  {validation.errors.feeNoteStatus}
                </p>
              )}
            </div>
          </div>
        </section>

        {/* 2. Budget details (Repeatable Lark-Style Blocks — gated on Application Details completeness) */}
        {isApplicationDetailsComplete && (
        <section className="space-y-4 pt-5 @sm:pt-6 border-t border-[#EDF1F5] dark:border-[#2A333E]">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-[#0F172A] dark:text-white">
              Budget details
            </h3>
            <span className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8] tabular-nums">
              {budgetRows.length}
            </span>
          </div>

          <div className="space-y-3">
            {budgetRows.map((row, index) => {
              const rowAmountError = attemptedSubmit ? validation.errors.rowAmounts[row.id] : undefined;
              const isOnlyRow = budgetRows.length <= 1;
              const isExpanded = isOnlyRow || row.id === effectiveActiveBudgetRowId;

              if (!isExpanded) {
                const parsedAmount = Number(String(row.amount).replace(/,/g, '').trim());
                const hasValidAmount = Number.isFinite(parsedAmount) && parsedAmount > 0;
                const cleanContent = row.content.trim();
                const cleanStandardItem = row.standardItems.trim();
                const primarySummary =
                  cleanContent || cleanStandardItem || `Budget details (${index + 1})`;
                const secondarySummary =
                  cleanContent && cleanStandardItem ? cleanStandardItem : null;

                return (
                  <div
                    key={row.id}
                    className={`rounded-lg border px-3.5 @sm:px-4 py-3 bg-[#FAFBFC] dark:bg-[#171C22]/70 transition-colors ${
                      rowAmountError
                        ? 'border-[#DC2626]/70 dark:border-rose-500/80'
                        : 'border-[#E2E8F0] dark:border-[#2E3742]'
                    }`}
                  >
                    <div className="flex flex-col @sm:flex-row @sm:items-center justify-between gap-2 @sm:gap-3">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2 text-xs min-w-0">
                          <span className="font-semibold text-[#64748B] dark:text-[#94A3B8] tabular-nums shrink-0">
                            {index + 1}.
                          </span>
                          <span className="font-medium text-[#0F172A] dark:text-[#EAECEE] truncate">
                            {primarySummary}
                          </span>
                          {secondarySummary && (
                            <>
                              <span
                                aria-hidden="true"
                                className="text-[#CBD5E1] dark:text-[#475569] shrink-0"
                              >
                                ·
                              </span>
                              <span className="text-[#64748B] dark:text-[#94A3B8] truncate">
                                {secondarySummary}
                              </span>
                            </>
                          )}
                        </div>
                        {rowAmountError && (
                          <p className="text-xs text-[#DC2626] dark:text-rose-400">
                            {rowAmountError}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center justify-between @sm:justify-end gap-3 shrink-0 pt-2 @sm:pt-0 border-t @sm:border-t-0 border-[#EDF1F5] dark:border-[#2A333E]">
                        <span
                          className={`text-xs font-semibold tabular-nums whitespace-nowrap ${
                            rowAmountError
                              ? 'text-[#DC2626] dark:text-rose-400'
                              : hasValidAmount
                              ? 'text-[#0F172A] dark:text-white'
                              : 'text-[#94A3B8] dark:text-slate-500'
                          }`}
                        >
                          {formatRequisitionMoney(hasValidAmount ? parsedAmount : 0, 'UGX')}
                        </span>
                        <span
                          aria-hidden="true"
                          className="hidden @sm:inline-block h-3.5 w-px bg-[#E2E8F0] dark:bg-[#2E3742]"
                        />
                        <button
                          type="button"
                          onClick={() => setActiveBudgetRowId(row.id)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB] dark:text-[#6698FF] hover:text-[#1D4ED8] hover:underline cursor-pointer transition-colors whitespace-nowrap"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={row.id}
                  className="rounded-lg border border-[#E2E8F0] dark:border-[#2E3742] bg-[#FAFBFC] dark:bg-[#171C22]/80 overflow-hidden"
                >
                  <div className="px-3.5 @sm:px-4 py-2.5 bg-[#F4F6F9]/85 dark:bg-[#1F2630]/80 border-b border-[#E8EDF2] dark:border-[#2A333E] flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#1E293B] dark:text-[#EAECEE] tabular-nums">
                      Budget details ({index + 1})
                    </span>
                    <div className="flex items-center gap-3.5">
                      <button
                        type="button"
                        onClick={() => handleCopyRow(row.id)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#2563EB] dark:text-[#6698FF] hover:text-[#1D4ED8] hover:underline cursor-pointer transition-colors"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteRow(row.id)}
                        disabled={isOnlyRow}
                        aria-disabled={isOnlyRow}
                        className={`inline-flex items-center gap-1.5 text-xs font-medium transition-colors ${
                          isOnlyRow
                            ? 'text-[#94A3B8] dark:text-slate-600 cursor-not-allowed'
                            : 'text-[#DC2626] dark:text-rose-400 hover:underline cursor-pointer'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>

                  <div className="p-3.5 @sm:p-4 space-y-3.5 @sm:space-y-4">
                    <div className="min-w-0">
                      <label
                        htmlFor={`mk-req-content-${row.id}`}
                        className="block text-[13px] font-medium text-[#334155] dark:text-[#E2E8F0] mb-1.5"
                      >
                        Content
                      </label>
                      <input
                        id={`mk-req-content-${row.id}`}
                        type="text"
                        value={row.content}
                        onChange={(e) => handleRowChange(row.id, 'content', e.target.value)}
                        placeholder="Please enter"
                        className={`${inputBaseClass} border-[#D5DDE6] dark:border-[#374350]`}
                      />
                    </div>

                    <div className="grid grid-cols-1 @md:grid-cols-2 gap-3.5 @sm:gap-4">
                      <div className="min-w-0">
                        <label
                          htmlFor={`mk-req-standard-${row.id}`}
                          className="block text-[13px] font-medium text-[#334155] dark:text-[#E2E8F0] mb-1.5"
                        >
                          Standard items
                        </label>
                        <select
                          id={`mk-req-standard-${row.id}`}
                          value={row.standardItems}
                          onChange={(e) => handleRowChange(row.id, 'standardItems', e.target.value)}
                          className={`${inputBaseClass} border-[#D5DDE6] dark:border-[#374350]`}
                        >
                          <option value="">Please select</option>
                          {activeStandardItems.map((item) => (
                            <option key={item} value={item}>
                              {item}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="min-w-0">
                        <label
                          htmlFor={`mk-req-amount-${row.id}`}
                          className="block text-[13px] font-medium text-[#334155] dark:text-[#E2E8F0] mb-1.5"
                        >
                          <span className="text-[#DC2626] mr-1">*</span>Amount in UGX
                        </label>
                        <input
                          id={`mk-req-amount-${row.id}`}
                          type="number"
                          min="1"
                          step="any"
                          required
                          inputMode="decimal"
                          value={row.amount}
                          onChange={(e) => handleRowChange(row.id, 'amount', e.target.value)}
                          placeholder="0"
                          className={`${inputBaseClass} tabular-nums ${
                            rowAmountError
                              ? 'border-[#DC2626] dark:border-rose-500'
                              : 'border-[#D5DDE6] dark:border-[#374350]'
                          }`}
                        />
                        {rowAmountError && (
                          <p className="mt-1.5 text-xs text-[#DC2626] dark:text-rose-400">
                            {rowAmountError}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleAddRow}
            className="w-full min-h-[38px] py-2.5 px-4 rounded-lg border border-dashed border-[#3370FF]/55 hover:border-[#3370FF] text-[#2563EB] dark:text-[#6698FF] hover:bg-[#3370FF]/[0.04] text-xs font-semibold transition-colors cursor-pointer"
          >
            + Add details
          </button>
        </section>
        )}

        {/* 3. Date required & 4. Total Amount in UGX */}
        <section className="pt-5 @sm:pt-6 border-t border-[#EDF1F5] dark:border-[#2A333E]">
          <div className="grid grid-cols-1 @md:grid-cols-2 gap-4 items-start">
            <div className="min-w-0">
              <label
                htmlFor="mk-req-date-required"
                className="block text-[13px] font-medium text-[#334155] dark:text-[#E2E8F0] mb-1.5"
              >
                <span className="text-[#DC2626] mr-1">*</span>Date required
              </label>
              <input
                id="mk-req-date-required"
                type="date"
                required
                value={dateRequired}
                onChange={(e) => {
                  setDateRequired(e.target.value);
                  if (submitError) setSubmitError(null);
                }}
                className={`${inputBaseClass} ${
                  attemptedSubmit && validation.errors.dateRequired
                    ? 'border-[#DC2626] dark:border-rose-500'
                    : 'border-[#D5DDE6] dark:border-[#374350]'
                }`}
              />
              {attemptedSubmit && validation.errors.dateRequired && (
                <p className="mt-1.5 text-xs text-[#DC2626] dark:text-rose-400">
                  {validation.errors.dateRequired}
                </p>
              )}
            </div>

            <div className="min-w-0">
              <label
                htmlFor="mk-req-total-amount"
                className="block text-[13px] font-medium text-[#334155] dark:text-[#E2E8F0] mb-1.5"
              >
                Total Amount in UGX
              </label>
              <div
                id="mk-req-total-amount"
                className="w-full min-w-0 min-h-[40px] px-3.5 py-2 rounded-lg border border-[#BFDBFE] dark:border-[#3370FF]/35 bg-[#F0F7FF] dark:bg-[#3370FF]/12 text-sm font-semibold text-[#1D4ED8] dark:text-[#6698FF] tabular-nums flex items-center truncate"
              >
                {formatRequisitionMoney(totalAmount, 'UGX')}
              </div>
            </div>
          </div>
        </section>

        {/* 5. Approval Process (Direct Approver Selection + Live Lark-Style Timeline) */}
        <section className="space-y-4 pt-5 @sm:pt-6 border-t border-[#EDF1F5] dark:border-[#2A333E]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-[#0F172A] dark:text-white">
              Approval Process
            </h3>
            <span
              className={`inline-flex items-center gap-1.5 text-xs font-medium shrink-0 ${
                isReadyForApproval
                  ? 'text-[#B45309] dark:text-amber-300'
                  : 'text-[#64748B] dark:text-[#94A3B8]'
              }`}
            >
              {isReadyForApproval ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A]" />
                  <span>Pending Approval</span>
                </>
              ) : (
                <>
                  <Clock className="w-3.5 h-3.5" />
                  <span>Pending Required Fields</span>
                </>
              )}
            </span>
          </div>

          {eligibleApprovers.length > 0 && (
            <div className="min-w-0">
              <label
                htmlFor="mk-req-approver"
                className="block text-[13px] font-medium text-[#334155] dark:text-[#E2E8F0] mb-1.5"
              >
                <span className="text-[#DC2626] mr-1">*</span>Approver
              </label>
              <select
                id="mk-req-approver"
                required
                value={selectedApproverId}
                onChange={(e) => {
                  setSelectedApproverId(e.target.value);
                  if (submitError) setSubmitError(null);
                }}
                className={`${inputBaseClass} truncate ${
                  attemptedSubmit && approverMissing
                    ? 'border-[#DC2626] dark:border-rose-500'
                    : 'border-[#D5DDE6] dark:border-[#374350]'
                }`}
              >
                <option value="">Please select final approver</option>
                {eligibleApprovers.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.name} — {opt.roleTitle}
                    {opt.isFinanceAssistant || opt.isAdminFinanceAssistant
                      ? ' (On Behalf of Firm Partner)'
                      : ''}
                  </option>
                ))}
              </select>
              {attemptedSubmit && approverMissing && (
                <p className="mt-1.5 text-xs text-[#DC2626] dark:text-rose-400">
                  Approver is required.
                </p>
              )}
            </div>
          )}

          {!isReadyForApproval ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#64748B] dark:text-[#94A3B8]">
              {missingLabelsWithApprover.map((label, idx) => (
                <React.Fragment key={label}>
                  {idx > 0 && <span aria-hidden="true" className="text-[#CBD5E1] dark:text-[#475569]">·</span>}
                  <span>{label}</span>
                </React.Fragment>
              ))}
            </div>
          ) : (
            <ol className="relative border-l border-[#DCE3EC] dark:border-[#334155] ml-2 pl-5 space-y-4 pt-1">
              {/* Node 1: Requester */}
              <li className="relative">
                <span className="absolute -left-[28.5px] top-0.5 w-4 h-4 rounded-full bg-[#3370FF] text-white flex items-center justify-center">
                  <User className="w-2.5 h-2.5" />
                </span>
                <div className="flex flex-col @sm:flex-row @sm:items-start justify-between gap-1 @sm:gap-3 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold text-[#0F172A] dark:text-white break-words">
                      {resolvedRequesterName}
                    </div>
                    <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] break-words">
                      Requester · {branchMeta.name}
                    </div>
                  </div>
                  <span className="text-[11px] font-medium text-[#16A34A] dark:text-emerald-400 whitespace-nowrap shrink-0">
                    Submit
                  </span>
                </div>
              </li>

              {/* Node 2: Direct Final Approver (No Level 2 Approval Gate) */}
              {approvalPath.steps.map((step) => (
                <li key={step.step} className="relative">
                  <span className="absolute -left-[28.5px] top-0.5 w-4 h-4 rounded-full bg-[#F59E0B] text-white flex items-center justify-center">
                    <UserCheck className="w-2.5 h-2.5" />
                  </span>
                  <div className="flex flex-col @sm:flex-row @sm:items-start justify-between gap-1 @sm:gap-3 text-xs">
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-semibold text-[#0F172A] dark:text-white break-words">
                        {step.approverName}
                      </div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] break-words">
                        {step.label} · {step.approverRole}
                      </div>
                    </div>
                    <span className="text-[11px] font-medium text-[#B45309] dark:text-amber-300 whitespace-nowrap shrink-0">
                      Final Approver
                    </span>
                  </div>
                </li>
              ))}

              {/* Node 3: Firm Partner Kept in Copy (CC) */}
              <li className="relative">
                <span className="absolute -left-[28.5px] top-0.5 w-4 h-4 rounded-full bg-[#0F766E] text-white flex items-center justify-center text-[9px] font-bold">
                  CC
                </span>
                <div className="flex flex-col @sm:flex-row @sm:items-start justify-between gap-1 @sm:gap-3 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold text-[#0F172A] dark:text-white break-words">
                      {approvalPath.ccPartnerName || 'Managing Partner (Firm Partner)'}
                    </div>
                    <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] break-words">
                      Firm Partner in Copy (CC) on submitted &amp; approved requisitions
                    </div>
                  </div>
                  <span className="text-[11px] font-medium text-[#0F766E] dark:text-teal-400 whitespace-nowrap shrink-0">
                    In Copy (CC)
                  </span>
                </div>
              </li>

              {/* Optional Node 4: Level 2 Notified-Only Recipients (No Approval Gate) */}
              {approvalPath.notifiedRecipients.map((recipient, idx) => (
                <li key={recipient.id || `notified-${idx}`} className="relative">
                  <span className="absolute -left-[28.5px] top-0.5 w-4 h-4 rounded-full bg-slate-400 text-white flex items-center justify-center text-[9px] font-bold">
                    i
                  </span>
                  <div className="flex flex-col @sm:flex-row @sm:items-start justify-between gap-1 @sm:gap-3 text-xs">
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-semibold text-[#0F172A] dark:text-white break-words">
                        {recipient.name}
                      </div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] break-words">
                        {recipient.roleTitle}
                      </div>
                    </div>
                    <span className="text-[11px] font-medium text-[#64748B] dark:text-slate-400 whitespace-nowrap shrink-0">
                      Notified Only
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>

        {submitError && (
          <div className="flex items-start gap-2.5 px-3.5 @sm:px-4 py-3 rounded-lg bg-[#FEF2F2] dark:bg-rose-950/40 border border-[#FECACA] dark:border-rose-800/60 text-xs font-medium text-[#B91C1C] dark:text-rose-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="min-w-0 break-words">{submitError}</span>
          </div>
        )}

        {/* Submit / Cancel Footer */}
        <div className="flex flex-col-reverse @sm:flex-row items-stretch @sm:items-center justify-end gap-2.5 pt-5 border-t border-[#EDF1F5] dark:border-[#2A333E]">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="w-full @sm:w-auto min-h-[40px] px-4 py-2 rounded-lg border border-[#D5DDE6] dark:border-[#374350] bg-white dark:bg-[#1D232A] text-xs font-semibold text-[#334155] dark:text-[#EAECEE] hover:bg-[#F8FAFC] dark:hover:bg-[#242C35] transition-colors cursor-pointer"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full @sm:w-auto min-h-[40px] inline-flex items-center justify-center gap-2 px-5 py-2 rounded-lg bg-[#3370FF] hover:bg-[#245BDB] disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            {isSubmitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>{isSubmitting ? 'Submitting...' : submitLabel}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
