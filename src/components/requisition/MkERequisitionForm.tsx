import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Trash2,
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
    setBudgetRows((prev) => [...prev, makeEmptyRow()]);
  };

  const handleCopyRow = (rowId: string) => {
    setBudgetRows((prev) => {
      const asNumeric: RequisitionBudgetRow[] = prev.map((r) => ({
        id: r.id,
        content: r.content,
        standardItems: r.standardItems,
        amount: Number(String(r.amount).replace(/,/g, '')) || 0,
      }));
      const sourceIdx = prev.findIndex((r) => r.id === rowId);
      if (sourceIdx === -1) return prev;
      const source = prev[sourceIdx];
      const clonedNumeric = cloneBudgetRow(asNumeric, rowId);
      const inserted = clonedNumeric[sourceIdx + 1];
      const next = [...prev];
      next.splice(sourceIdx + 1, 0, {
        id: inserted.id,
        content: source.content,
        standardItems: source.standardItems,
        amount: source.amount,
      });
      return next;
    });
  };

  const handleDeleteRow = (rowId: string) => {
    if (budgetRows.length <= 1) return;
    setBudgetRows((prev) => {
      const asNumeric: RequisitionBudgetRow[] = prev.map((r) => ({
        id: r.id,
        content: r.content,
        standardItems: r.standardItems,
        amount: Number(String(r.amount).replace(/,/g, '')) || 0,
      }));
      const keptIds = new Set(removeBudgetRowSafely(asNumeric, rowId).map((r) => r.id));
      const next = prev.filter((r) => keptIds.has(r.id));
      return next.length > 0 ? next : prev;
    });
  };

  const resetForm = () => {
    setActivityName('');
    setActivityInfo('');
    setFeeNoteStatus('');
    setBudgetRows([makeEmptyRow()]);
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
    'w-full px-3 py-2 rounded-md border bg-white dark:bg-[#171C22] text-sm text-[#1D2D3E] dark:text-[#EAECEE] placeholder:text-[#8A9DB2] focus:outline-none focus:ring-2 focus:ring-[#3370FF]/25 focus:border-[#3370FF] transition';

  return (
    <form
      onSubmit={handleFormSubmit}
      noValidate
      className={`rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]`}
    >
      {/* Lark-Style Template Header */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-[#E5E8EC] dark:border-[#2E3742] bg-[#F7F9FC] dark:bg-[#171C22] flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-[#1D2D3E] dark:text-white leading-tight">
            MK eRequisition
          </h2>
          <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
            Used for requesting activity funds
          </p>
        </div>
        <div className="text-right text-xs text-[#556B82] dark:text-[#8A9DB2]">
          <div className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
            {resolvedRequesterName}
          </div>
          <div>
            {branchMeta.name} ({branchMeta.id})
          </div>
        </div>
      </div>

      <div className={compact ? 'p-4 space-y-5' : 'p-4 sm:p-5 space-y-5'}>
        {/* 1. Application Details */}
        <section className="space-y-3.5">
          <h3 className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE] uppercase tracking-wider">
            Application Details
          </h3>

          <div className="space-y-3.5">
            <div>
              <label
                htmlFor="mk-req-activity-name"
                className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
              >
                <span className="text-[#AA0808] mr-0.5">*</span>Activity name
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
                    ? 'border-[#AA0808] dark:border-rose-500'
                    : 'border-[#D0D7DE] dark:border-[#394553]'
                }`}
              />
              {attemptedSubmit && validation.errors.activityName && (
                <p className="mt-1 text-xs text-[#AA0808] dark:text-rose-400">
                  {validation.errors.activityName}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="mk-req-activity-info"
                className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
              >
                Activity info
              </label>
              <textarea
                id="mk-req-activity-info"
                rows={2}
                value={activityInfo}
                onChange={(e) => setActivityInfo(e.target.value)}
                placeholder="Please enter"
                className={`${inputBaseClass} border-[#D0D7DE] dark:border-[#394553] resize-y`}
              />
            </div>

            <div>
              <label
                htmlFor="mk-req-fee-note-status"
                className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
              >
                <span className="text-[#AA0808] mr-0.5">*</span>Fee note Status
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
                    ? 'border-[#AA0808] dark:border-rose-500'
                    : 'border-[#D0D7DE] dark:border-[#394553]'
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
                <p className="mt-1 text-xs text-[#AA0808] dark:text-rose-400">
                  {validation.errors.feeNoteStatus}
                </p>
              )}
            </div>
          </div>
        </section>

        {/* 2. Budget details (Repeatable Lark-Style Blocks — gated on Application Details completeness) */}
        {isApplicationDetailsComplete && (
        <section className="space-y-3 pt-1 border-t border-[#E5E8EC] dark:border-[#2E3742]">
          <div className="flex items-center justify-between gap-2 pt-3">
            <h3 className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE] uppercase tracking-wider">
              Budget details
            </h3>
            <span className="text-xs font-medium text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
              {budgetRows.length}
            </span>
          </div>

          <div className="space-y-3">
            {budgetRows.map((row, index) => {
              const rowAmountError = attemptedSubmit ? validation.errors.rowAmounts[row.id] : undefined;
              const isOnlyRow = budgetRows.length <= 1;

              return (
                <div
                  key={row.id}
                  className="rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-[#F8FAFC] dark:bg-[#171C22] overflow-hidden"
                >
                  <div className="px-3 py-2 bg-[#F1F4F9] dark:bg-[#1F2630] border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">
                      Budget details ({index + 1})
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleCopyRow(row.id)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#3370FF] dark:text-[#6698FF] hover:underline cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteRow(row.id)}
                        disabled={isOnlyRow}
                        aria-disabled={isOnlyRow}
                        className={`inline-flex items-center gap-1 text-xs font-semibold transition ${
                          isOnlyRow
                            ? 'text-[#98A6B5] dark:text-slate-600 cursor-not-allowed'
                            : 'text-[#AA0808] dark:text-rose-400 hover:underline cursor-pointer'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>

                  <div className="p-3 space-y-3">
                    <div>
                      <label
                        htmlFor={`mk-req-content-${row.id}`}
                        className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
                      >
                        Content
                      </label>
                      <input
                        id={`mk-req-content-${row.id}`}
                        type="text"
                        value={row.content}
                        onChange={(e) => handleRowChange(row.id, 'content', e.target.value)}
                        placeholder="Please enter"
                        className={`${inputBaseClass} border-[#D0D7DE] dark:border-[#394553]`}
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor={`mk-req-standard-${row.id}`}
                          className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
                        >
                          Standard items
                        </label>
                        <select
                          id={`mk-req-standard-${row.id}`}
                          value={row.standardItems}
                          onChange={(e) => handleRowChange(row.id, 'standardItems', e.target.value)}
                          className={`${inputBaseClass} border-[#D0D7DE] dark:border-[#394553]`}
                        >
                          <option value="">Please select</option>
                          {activeStandardItems.map((item) => (
                            <option key={item} value={item}>
                              {item}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor={`mk-req-amount-${row.id}`}
                          className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
                        >
                          <span className="text-[#AA0808] mr-0.5">*</span>Amount in UGX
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
                              ? 'border-[#AA0808] dark:border-rose-500'
                              : 'border-[#D0D7DE] dark:border-[#394553]'
                          }`}
                        />
                        {rowAmountError && (
                          <p className="mt-1 text-xs text-[#AA0808] dark:text-rose-400">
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
            className="w-full py-2 px-3 rounded-md border border-dashed border-[#3370FF] text-[#3370FF] dark:text-[#6698FF] hover:bg-[#3370FF]/5 text-xs font-semibold transition cursor-pointer"
          >
            + Add details
          </button>
        </section>
        )}

        {/* 3. Date required & 4. Total Amount in UGX */}
        <section className="space-y-3.5 pt-3 border-t border-[#E5E8EC] dark:border-[#2E3742]">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-start">
            <div>
              <label
                htmlFor="mk-req-date-required"
                className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
              >
                <span className="text-[#AA0808] mr-0.5">*</span>Date required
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
                    ? 'border-[#AA0808] dark:border-rose-500'
                    : 'border-[#D0D7DE] dark:border-[#394553]'
                }`}
              />
              {attemptedSubmit && validation.errors.dateRequired && (
                <p className="mt-1 text-xs text-[#AA0808] dark:text-rose-400">
                  {validation.errors.dateRequired}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="mk-req-total-amount"
                className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
              >
                Total Amount in UGX
              </label>
              <div
                id="mk-req-total-amount"
                className="w-full px-3 py-2 rounded-md border border-[#B3D7FF] dark:border-[#3370FF]/40 bg-[#F0F6FF] dark:bg-[#3370FF]/15 text-sm font-bold text-[#1D4ED8] dark:text-[#6698FF] tabular-nums"
              >
                {formatRequisitionMoney(totalAmount, 'UGX')}
              </div>
            </div>
          </div>
        </section>

        {/* 5. Approval Process (Direct Approver Selection + Live Lark-Style Timeline) */}
        <section className="space-y-3 pt-3 border-t border-[#E5E8EC] dark:border-[#2E3742]">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE] uppercase tracking-wider">
              Approval Process
            </h3>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border text-[11px] font-semibold ${
                isReadyForApproval
                  ? 'bg-[#FFF4E5] dark:bg-amber-950/60 text-[#C35500] dark:text-amber-300 border-[#FAD6A5] dark:border-amber-800/60'
                  : 'bg-[#F5F6F7] dark:bg-[#171C22] text-[#556B82] dark:text-[#8A9DB2] border-[#D9DFE6] dark:border-[#2E3742]'
              }`}
            >
              {isReadyForApproval ? (
                <>
                  <CheckCircle2 className="w-3 h-3 text-[#188918]" />
                  <span>Pending Approval</span>
                </>
              ) : (
                <>
                  <Clock className="w-3 h-3" />
                  <span>Pending Required Fields</span>
                </>
              )}
            </span>
          </div>

          {eligibleApprovers.length > 0 && (
            <div>
              <label
                htmlFor="mk-req-approver"
                className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
              >
                <span className="text-[#AA0808] mr-0.5">*</span>Approver
              </label>
              <select
                id="mk-req-approver"
                required
                value={selectedApproverId}
                onChange={(e) => {
                  setSelectedApproverId(e.target.value);
                  if (submitError) setSubmitError(null);
                }}
                className={`${inputBaseClass} ${
                  attemptedSubmit && approverMissing
                    ? 'border-[#AA0808] dark:border-rose-500'
                    : 'border-[#D0D7DE] dark:border-[#394553]'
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
                <p className="mt-1 text-xs text-[#AA0808] dark:text-rose-400">
                  Approver is required.
                </p>
              )}
            </div>
          )}

          {!isReadyForApproval ? (
            <div className="flex flex-wrap gap-1.5">
              {missingLabelsWithApprover.map((label) => (
                <span
                  key={label}
                  className="inline-flex items-center px-2 py-0.5 rounded bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-[11px] font-medium text-[#556B82] dark:text-[#A9B7C6]"
                >
                  {label}
                </span>
              ))}
            </div>
          ) : (
            <ol className="relative border-l-2 border-[#D0D7DE] dark:border-[#394553] ml-2.5 pl-4 space-y-3">
              {/* Node 1: Requester */}
              <li className="relative">
                <span className="absolute -left-[23px] top-0.5 w-4 h-4 rounded-full bg-[#3370FF] text-white flex items-center justify-center">
                  <User className="w-2.5 h-2.5" />
                </span>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold text-[#1D2D3E] dark:text-white">
                      {resolvedRequesterName}
                    </div>
                    <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                      Requester · {branchMeta.name}
                    </div>
                  </div>
                  <span className="text-[11px] font-semibold text-[#188918] dark:text-emerald-400">
                    Submit
                  </span>
                </div>
              </li>

              {/* Node 2: Direct Final Approver (No Level 2 Approval Gate) */}
              {approvalPath.steps.map((step) => (
                <li key={step.step} className="relative">
                  <span className="absolute -left-[23px] top-0.5 w-4 h-4 rounded-full bg-[#F59E0B] text-white flex items-center justify-center">
                    <UserCheck className="w-2.5 h-2.5" />
                  </span>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-semibold text-[#1D2D3E] dark:text-white">
                        {step.approverName}
                      </div>
                      <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                        {step.label} · {step.approverRole}
                      </div>
                    </div>
                    <span className="text-[11px] font-semibold text-[#C35500] dark:text-amber-300">
                      Final Approver
                    </span>
                  </div>
                </li>
              ))}

              {/* Node 3: Firm Partner Kept in Copy (CC) */}
              <li className="relative">
                <span className="absolute -left-[23px] top-0.5 w-4 h-4 rounded-full bg-[#0F766E] text-white flex items-center justify-center text-[9px] font-bold">
                  CC
                </span>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold text-[#1D2D3E] dark:text-white">
                      {approvalPath.ccPartnerName || 'Managing Partner (Firm Partner)'}
                    </div>
                    <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                      Firm Partner in Copy (CC) on submitted &amp; approved requisitions
                    </div>
                  </div>
                  <span className="text-[11px] font-semibold text-[#0F766E] dark:text-teal-400">
                    In Copy (CC)
                  </span>
                </div>
              </li>

              {/* Optional Node 4: Level 2 Notified-Only Recipients (No Approval Gate) */}
              {approvalPath.notifiedRecipients.map((recipient, idx) => (
                <li key={recipient.id || `notified-${idx}`} className="relative">
                  <span className="absolute -left-[23px] top-0.5 w-4 h-4 rounded-full bg-slate-400 text-white flex items-center justify-center text-[9px] font-bold">
                    i
                  </span>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-semibold text-[#1D2D3E] dark:text-white">
                        {recipient.name}
                      </div>
                      <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                        {recipient.roleTitle}
                      </div>
                    </div>
                    <span className="text-[11px] font-semibold text-[#556B82] dark:text-slate-400">
                      Notified Only
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>

        {submitError && (
          <div className="flex items-center gap-2 px-3 py-2.5 rounded-md bg-[#FFEFEF] dark:bg-rose-950/40 border border-[#F7B9B9] dark:border-rose-800/60 text-xs font-medium text-[#AA0808] dark:text-rose-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{submitError}</span>
          </div>
        )}

        {/* Submit / Cancel Footer */}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#E5E8EC] dark:border-[#2E3742]">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 rounded-md border border-[#D0D7DE] dark:border-[#394553] bg-white dark:bg-[#1D232A] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#242C35] transition cursor-pointer"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={isSubmitting}
            className="inline-flex items-center justify-center gap-2 px-5 py-2 rounded-md bg-[#3370FF] hover:bg-[#245BDB] disabled:opacity-60 text-white text-xs font-semibold transition cursor-pointer"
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
