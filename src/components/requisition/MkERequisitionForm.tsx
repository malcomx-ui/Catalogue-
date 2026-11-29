import React, { useMemo, useState } from 'react';
import {
  Copy,
  Trash2,
  Send,
  CheckCircle2,
  Clock,
  AlertCircle,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import {
  FEE_NOTE_STATUS_OPTIONS,
  type CreateCashRequisitionInput,
  type FeeNoteStatus,
  type RequisitionBudgetRow,
  createBudgetRow,
  cloneBudgetRow,
  removeBudgetRowSafely,
  computeBudgetRowsTotal,
  validateERequisitionInput,
  formatRequisitionMoney,
} from '../../lib/cashRequisitionStore';

export interface MkERequisitionFormProps {
  requesterName: string;
  requesterRole: string;
  requesterId?: string;
  requesterEmail?: string;
  branch: string;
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
  branch,
  onSubmit,
  onCancel,
  submitLabel = 'Submit eRequisition',
  compact = false,
}: MkERequisitionFormProps) {
  const [activityName, setActivityName] = useState('');
  const [activityInfo, setActivityInfo] = useState('');
  const [feeNoteStatus, setFeeNoteStatus] = useState<FeeNoteStatus | ''>('');
  const [dateRequired, setDateRequired] = useState('');
  const [budgetRows, setBudgetRows] = useState<EditableBudgetRow[]>(() => [makeEmptyRow()]);
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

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

  const totalAmount = useMemo(() => computeBudgetRowsTotal(budgetRows), [budgetRows]);
  const isReadyForApproval = validation.valid;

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
      const source = prev.find((r) => r.id === rowId);
      const clonedNumeric = cloneBudgetRow(asNumeric, rowId);
      const sourceIdx = prev.findIndex((r) => r.id === rowId);
      if (sourceIdx === -1 || !source) return prev;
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
    setDateRequired('');
    setBudgetRows([makeEmptyRow()]);
    setAttemptedSubmit(false);
    setSubmitError(null);
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAttemptedSubmit(true);
    setSubmitError(null);

    if (!validation.valid) {
      setSubmitError('Complete all required fields with positive Budget details amounts.');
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
        branch,
        requesterId,
        requesterEmail,
        requesterName,
        requesterRole,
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
    'w-full px-3 py-2 rounded-md border bg-white dark:bg-[#171C22] text-sm text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/30 focus:border-[#0070F2] transition';

  return (
    <form onSubmit={handleFormSubmit} noValidate className={compact ? 'space-y-4' : 'space-y-5'}>
      {/* Form Title Bar */}
      <div className="rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F7FA] dark:bg-[#171C22] px-4 py-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-[#1D2D3E] dark:text-white leading-tight">
            MK eRequisition
          </h2>
          <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
            Used for requesting activity funds
          </p>
        </div>
        <div className="text-right text-xs text-[#556B82] dark:text-[#8A9DB2]">
          <div className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">{requesterName}</div>
          <div>{branch}</div>
        </div>
      </div>

      {/* Section 1: Application Details */}
      <section className="rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] p-4 space-y-3.5">
        <h3 className="text-xs font-bold uppercase tracking-wider text-[#1D2D3E] dark:text-[#EAECEE] border-b border-[#E5E8EC] dark:border-[#2E3742] pb-2">
          Application Details
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="sm:col-span-2">
            <label
              htmlFor="mk-req-activity-name"
              className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
            >
              Activity name <span className="text-[#AA0808]">*</span>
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
              placeholder="Enter activity name"
              className={`${inputBaseClass} ${
                attemptedSubmit && validation.errors.activityName
                  ? 'border-[#AA0808] dark:border-rose-500'
                  : 'border-[#BCC6D2] dark:border-[#394553]'
              }`}
            />
            {attemptedSubmit && validation.errors.activityName && (
              <p className="mt-1 text-xs text-[#AA0808] dark:text-rose-400">
                {validation.errors.activityName}
              </p>
            )}
          </div>

          <div className="sm:col-span-2">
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
              placeholder="Enter activity info"
              className={`${inputBaseClass} border-[#BCC6D2] dark:border-[#394553] resize-y`}
            />
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="mk-req-fee-note-status"
              className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
            >
              Fee note Status <span className="text-[#AA0808]">*</span>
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
                  : 'border-[#BCC6D2] dark:border-[#394553]'
              }`}
            >
              <option value="">Select Fee note Status</option>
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

      {/* Section 2: Budget details */}
      <section className="rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 border-b border-[#E5E8EC] dark:border-[#2E3742] pb-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#1D2D3E] dark:text-[#EAECEE]">
            Budget details
          </h3>
          <span className="text-xs font-semibold text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
            {budgetRows.length} {budgetRows.length === 1 ? 'item' : 'items'}
          </span>
        </div>

        <div className="space-y-3">
          {budgetRows.map((row, index) => {
            const rowAmountError = attemptedSubmit ? validation.errors.rowAmounts[row.id] : undefined;
            const isOnlyRow = budgetRows.length <= 1;

            return (
              <div
                key={row.id}
                className="rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-[#F8FAFC] dark:bg-[#171C22] p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">
                    #{index + 1}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyRow(row.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#BCC6D2] dark:border-[#394553] bg-white dark:bg-[#1D232A] hover:border-[#0070F2] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] transition cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5 text-[#0070F2]" />
                      <span>Copy</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteRow(row.id)}
                      disabled={isOnlyRow}
                      aria-disabled={isOnlyRow}
                      title={isOnlyRow ? 'At least one Budget details row is required' : 'Delete row'}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border text-xs font-semibold transition ${
                        isOnlyRow
                          ? 'border-[#D9DFE6] dark:border-[#2E3742] bg-[#F1F3F5] dark:bg-[#222933] text-[#98A6B5] dark:text-slate-500 cursor-not-allowed'
                          : 'border-[#F7B9B9] dark:border-rose-800/70 bg-white dark:bg-[#1D232A] hover:bg-[#FFEFEF] dark:hover:bg-rose-950/40 text-[#AA0808] dark:text-rose-300 cursor-pointer'
                      }`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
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
                      placeholder="Content"
                      className={`${inputBaseClass} border-[#BCC6D2] dark:border-[#394553]`}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`mk-req-standard-${row.id}`}
                      className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
                    >
                      Standard items
                    </label>
                    <input
                      id={`mk-req-standard-${row.id}`}
                      type="text"
                      value={row.standardItems}
                      onChange={(e) => handleRowChange(row.id, 'standardItems', e.target.value)}
                      placeholder="Standard items"
                      className={`${inputBaseClass} border-[#BCC6D2] dark:border-[#394553]`}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`mk-req-amount-${row.id}`}
                      className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
                    >
                      Amount in UGX <span className="text-[#AA0808]">*</span>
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
                          : 'border-[#BCC6D2] dark:border-[#394553]'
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
            );
          })}
        </div>

        <button
          type="button"
          onClick={handleAddRow}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-dashed border-[#0070F2] text-[#0070F2] dark:text-[#4DB1FF] hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/10 text-xs font-semibold transition cursor-pointer"
        >
          <span>+ Add details</span>
        </button>
      </section>

      {/* Section 3: Date required & Total Amount in UGX */}
      <section className="rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-start">
          <div>
            <label
              htmlFor="mk-req-date-required"
              className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
            >
              Date required <span className="text-[#AA0808]">*</span>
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
                  : 'border-[#BCC6D2] dark:border-[#394553]'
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
              className="w-full px-3 py-2 rounded-md border border-[#B3D7FF] dark:border-[#0070F2]/40 bg-[#EBF5FF] dark:bg-[#0070F2]/15 text-sm font-bold text-[#0057D2] dark:text-[#4DB1FF] tabular-nums"
            >
              {formatRequisitionMoney(totalAmount, 'UGX')}
            </div>
          </div>
        </div>
      </section>

      {/* Section 4: Approval Process (Updates Dynamically) */}
      <section
        className={`rounded-lg border p-4 space-y-3 transition-colors ${
          isReadyForApproval
            ? 'border-[#B7E4C0] dark:border-emerald-800/70 bg-[#F4FBF6] dark:bg-emerald-950/20'
            : 'border-[#D9DFE6] dark:border-[#2E3742] bg-[#F8FAFC] dark:bg-[#171C22]'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E8EC] dark:border-[#2E3742] pb-2">
          <div className="flex items-center gap-2">
            <ShieldCheck
              className={`w-4 h-4 ${
                isReadyForApproval ? 'text-[#188918] dark:text-emerald-400' : 'text-[#556B82]'
              }`}
            />
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#1D2D3E] dark:text-[#EAECEE]">
              Approval Process
            </h3>
          </div>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border text-[11px] font-semibold ${
              isReadyForApproval
                ? 'bg-[#FFF4E5] dark:bg-amber-950/60 text-[#C35500] dark:text-amber-300 border-[#FAD6A5] dark:border-amber-800/60'
                : 'bg-white dark:bg-[#1D232A] text-[#556B82] dark:text-[#8A9DB2] border-[#D9DFE6] dark:border-[#2E3742]'
            }`}
          >
            {isReadyForApproval ? (
              <>
                <CheckCircle2 className="w-3 h-3 text-[#188918]" />
                <span>Ready · Pending Approval</span>
              </>
            ) : (
              <>
                <Clock className="w-3 h-3" />
                <span>Incomplete</span>
              </>
            )}
          </span>
        </div>

        {!isReadyForApproval ? (
          <div className="text-xs text-[#556B82] dark:text-[#8A9DB2] space-y-1.5">
            <p className="font-medium text-[#1D2D3E] dark:text-[#EAECEE]">
              Required before submission:
            </p>
            <div className="flex flex-wrap gap-1.5">
              {validation.missingLabels.map((label) => (
                <span
                  key={label}
                  className="inline-flex items-center px-2 py-0.5 rounded bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] text-[11px] font-medium text-[#556B82] dark:text-[#A9B7C6]"
                >
                  {label}
                </span>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-2.5 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="p-2.5 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742]">
                <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">Activity</div>
                <div className="font-semibold text-[#1D2D3E] dark:text-white truncate">
                  {activityName.trim()}
                </div>
              </div>
              <div className="p-2.5 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742]">
                <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">Fee note Status</div>
                <div className="font-semibold text-[#1D2D3E] dark:text-white">{feeNoteStatus}</div>
              </div>
              <div className="p-2.5 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742]">
                <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">Date required</div>
                <div className="font-semibold text-[#1D2D3E] dark:text-white tabular-nums">
                  {dateRequired}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742]">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[#C35500]" />
                <span className="font-semibold text-[#1D2D3E] dark:text-white">
                  Approver: Managing Partner / Finance Approver
                </span>
              </div>
              <span className="font-bold text-[#0057D2] dark:text-[#4DB1FF] tabular-nums">
                {formatRequisitionMoney(totalAmount, 'UGX')}
              </span>
            </div>
          </div>
        )}
      </section>

      {submitError && (
        <div className="flex items-center gap-2 px-3 py-2.5 rounded-md bg-[#FFEFEF] dark:bg-rose-950/40 border border-[#F7B9B9] dark:border-rose-800/60 text-xs font-medium text-[#AA0808] dark:text-rose-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{submitError}</span>
        </div>
      )}

      {/* Form Footer Actions */}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-md border border-[#BCC6D2] dark:border-[#394553] bg-white dark:bg-[#1D232A] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#242C35] transition cursor-pointer"
          >
            Cancel
          </button>
        )}
        <button
          type="submit"
          disabled={isSubmitting}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-60 text-white text-xs font-semibold transition cursor-pointer"
        >
          {isSubmitting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Send className="w-3.5 h-3.5" />
          )}
          <span>{isSubmitting ? 'Submitting...' : submitLabel}</span>
        </button>
      </div>
    </form>
  );
}
