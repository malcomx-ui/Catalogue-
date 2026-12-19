import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  FileCheck2,
  Hash,
  History,
  Loader2,
  RotateCcw,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import {
  MortgageLifecycleEvent,
  extractMortgageLifecycleState,
} from '../../../utils/mortgageLifecycle';
import { computeDueBalance } from '../../../utils/mortgagePayment';

export interface MortgageSettlementTarget {
  id: string;
  borrower_name: string;
  property_description?: string;
  prn?: string;
  grand_total?: number;
  amount_paid?: number;
  due_balance?: number;
  file_lifecycle_status?: string;
  settled_date?: string;
  settlement_ref?: string;
  settled_by?: string;
  metadata?: Record<string, any>;
}

interface MortgageSettlementModalProps {
  isOpen: boolean;
  mode: 'settle' | 'reopen';
  bankLabel: string;
  record: MortgageSettlementTarget | null;
  actorName: string;
  onClose: () => void;
  onConfirm: (payload: {
    settled_date?: string;
    settlement_ref?: string;
    reason?: string;
  }) => Promise<void>;
}

const fmtAmount = (n?: number) => {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return '0';
  return num.toLocaleString('en-US', { maximumFractionDigits: 0 });
};

export const MortgageSettlementModal: React.FC<MortgageSettlementModalProps> = ({
  isOpen,
  mode,
  bankLabel,
  record,
  actorName,
  onClose,
  onConfirm,
}) => {
  const todayIso = new Date().toISOString().slice(0, 10);
  const [settledDate, setSettledDate] = useState(todayIso);
  const [settlementRef, setSettlementRef] = useState('');
  const [reopenReason, setReopenReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !record) return;
    const lifecycle = extractMortgageLifecycleState(record);
    setSettledDate(lifecycle.settled_date || new Date().toISOString().slice(0, 10));
    setSettlementRef(lifecycle.settlement_ref || '');
    setReopenReason('');
    setErrorMsg(null);
    setSubmitting(false);
  }, [isOpen, mode, record?.id]);

  if (!isOpen || !record) return null;

  const grandTotal = Number(record.grand_total || 0);
  const amountPaid = Number(record.amount_paid || 0);
  const dueBalance =
    record.due_balance !== undefined && record.due_balance !== null
      ? Math.max(0, Number(record.due_balance) || 0)
      : computeDueBalance(grandTotal, amountPaid);
  const hasOutstandingDue = dueBalance > 0;
  const lifecycle = extractMortgageLifecycleState(record);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    if (mode === 'settle' && !settledDate.trim()) {
      setErrorMsg('Please select the settlement date.');
      return;
    }
    setSubmitting(true);
    try {
      await onConfirm(
        mode === 'settle'
          ? {
              settled_date: settledDate.trim(),
              settlement_ref: settlementRef.trim(),
            }
          : {
              reason: reopenReason.trim(),
            }
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to update file settlement status.');
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm"
      onClick={() => !submitting && onClose()}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={`flex items-center justify-between px-5 py-4 text-white ${
            mode === 'settle'
              ? 'bg-gradient-to-r from-emerald-700 to-teal-700'
              : 'bg-gradient-to-r from-amber-600 to-orange-600'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {mode === 'settle' ? (
              <FileCheck2 className="h-5 w-5 shrink-0" />
            ) : (
              <RotateCcw className="h-5 w-5 shrink-0" />
            )}
            <div className="min-w-0">
              <h3 className="text-sm font-bold truncate">
                {mode === 'settle'
                  ? 'Confirm Loan / Client Settlement'
                  : 'Reopen Settled Mortgage to Active'}
              </h3>
              <p className="text-[11px] text-white/85 truncate">{bankLabel}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg p-1.5 text-white/80 hover:bg-white/15 hover:text-white disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Borrower & Financial Summary */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Borrower / Client
                </p>
                <p className="text-sm font-bold text-slate-900 break-words">
                  {record.borrower_name || '—'}
                </p>
                {record.property_description && (
                  <p className="text-xs text-slate-600 line-clamp-2 mt-0.5">
                    {record.property_description}
                  </p>
                )}
              </div>
              <span className="shrink-0 rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                PRN: {record.prn || '—'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-200 text-xs">
              <div>
                <span className="block text-[10px] font-semibold uppercase text-slate-500">
                  Grand Total
                </span>
                <span className="font-semibold tabular-nums text-slate-800">
                  {fmtAmount(grandTotal)}
                </span>
              </div>
              <div>
                <span className="block text-[10px] font-semibold uppercase text-slate-500">
                  Amount Paid
                </span>
                <span className="font-bold tabular-nums text-slate-900">
                  {fmtAmount(amountPaid)}
                </span>
              </div>
              <div>
                <span className="block text-[10px] font-semibold uppercase text-slate-500">
                  Due Bal
                </span>
                <span
                  className={`font-bold tabular-nums ${
                    hasOutstandingDue ? 'text-rose-700' : 'text-emerald-700'
                  }`}
                >
                  {hasOutstandingDue ? `UGX ${fmtAmount(dueBalance)}` : 'Nil'}
                </span>
              </div>
            </div>
          </div>

          {mode === 'settle' ? (
            <>
              {hasOutstandingDue && (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-3 text-xs text-amber-950">
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-bold text-amber-900">
                      Outstanding Due Balance: UGX {fmtAmount(dueBalance)}
                    </p>
                    <p className="text-[11px] leading-relaxed text-amber-900/90">
                      This mortgage still has an unpaid fee balance. Marking the file as{' '}
                      <strong>Settled</strong> only updates the client/loan lifecycle and moves it
                      to <strong>Settled Mortgages</strong> — it will <strong>not</strong> alter
                      Amount Paid, Due Bal, or payment history.
                    </p>
                  </div>
                </div>
              )}

              {!hasOutstandingDue && (
                <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 text-[11px] text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                  <p>
                    Fee balance is <strong>Nil</strong>. Settling moves this file out of Active
                    Mortgages into the <strong>Settled Mortgages</strong> register while preserving
                    it in exports, reports, and audit logs.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                    <Calendar className="h-3.5 w-3.5 text-slate-400" />
                    Settled Date <span className="text-rose-600">*</span>
                  </label>
                  <input
                    type="date"
                    required
                    value={settledDate}
                    onChange={(e) => setSettledDate(e.target.value)}
                    disabled={submitting}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>
                <div>
                  <label className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                    <Hash className="h-3.5 w-3.5 text-slate-400" />
                    Settlement / Release Ref
                  </label>
                  <input
                    type="text"
                    maxLength={160}
                    value={settlementRef}
                    onChange={(e) => setSettlementRef(e.target.value)}
                    placeholder="e.g. Release Deed / Bank Letter Ref"
                    disabled={submitting}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                <span className="inline-flex items-center gap-1.5 text-slate-500 font-medium">
                  <UserCheck className="h-3.5 w-3.5 text-slate-400" />
                  Settled By
                </span>
                <span className="font-semibold text-slate-800">{actorName || 'Current User'}</span>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-950 space-y-1">
                <p className="font-semibold flex items-center gap-1.5 text-amber-900">
                  <ShieldCheck className="h-4 w-4 text-amber-600" />
                  Approver / Super Admin Action
                </p>
                <p className="text-[11px] leading-relaxed text-amber-900/90">
                  Reopening returns this file to <strong>Active Mortgages</strong> without modifying
                  payment amounts or history. Previously settled on{' '}
                  <strong>{lifecycle.settled_date || '—'}</strong>
                  {lifecycle.settlement_ref ? ` (Ref: ${lifecycle.settlement_ref})` : ''}
                  {lifecycle.settled_by ? ` by ${lifecycle.settled_by}` : ''}.
                </p>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Reason for Reopening (recorded in audit log)
                </label>
                <textarea
                  rows={2}
                  maxLength={300}
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  placeholder="Optional note explaining why this settled file is being returned to Active..."
                  disabled={submitting}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-800 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                />
              </div>
            </>
          )}

          {errorMsg && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {errorMsg}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold text-white shadow-sm disabled:opacity-50 ${
                mode === 'settle'
                  ? hasOutstandingDue
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-amber-600 hover:bg-amber-700'
              }`}
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : mode === 'settle' ? (
                <FileCheck2 className="h-3.5 w-3.5" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" />
              )}
              {mode === 'settle'
                ? hasOutstandingDue
                  ? 'Confirm Settle Anyway'
                  : 'Confirm Mark as Settled'
                : 'Confirm Reopen to Active'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface MortgageLifecycleDetailsCardProps {
  record: MortgageSettlementTarget;
  canMarkSettled: boolean;
  canReopenSettled: boolean;
  onRequestSettle: () => void;
  onRequestReopen: () => void;
}

export const MortgageLifecycleDetailsCard: React.FC<MortgageLifecycleDetailsCardProps> = ({
  record,
  canMarkSettled,
  canReopenSettled,
  onRequestSettle,
  onRequestReopen,
}) => {
  const lifecycle = extractMortgageLifecycleState(record);
  const isSettled = lifecycle.file_lifecycle_status === 'settled';
  const history: MortgageLifecycleEvent[] = [...lifecycle.lifecycle_history].reverse();

  return (
    <div
      className={`rounded-xl border p-4 space-y-3 ${
        isSettled ? 'border-emerald-200 bg-emerald-50/40' : 'border-slate-200 bg-slate-50/70'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileCheck2
            className={`h-4 w-4 ${isSettled ? 'text-emerald-700' : 'text-slate-500'}`}
          />
          <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Loan / Client File Settlement
          </span>
          <span
            className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-bold ${
              isSettled
                ? 'border-emerald-300 bg-emerald-100 text-emerald-800'
                : 'border-sky-200 bg-sky-50 text-sky-800'
            }`}
          >
            {isSettled ? 'Settled' : 'Active'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {!isSettled && canMarkSettled && (
            <button
              type="button"
              onClick={onRequestSettle}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 shadow-sm"
            >
              <FileCheck2 className="h-3.5 w-3.5" />
              Mark as Settled
            </button>
          )}
          {isSettled && canReopenSettled && (
            <button
              type="button"
              onClick={onRequestReopen}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reopen to Active
            </button>
          )}
        </div>
      </div>

      {isSettled ? (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <div className="rounded-lg border border-emerald-200/80 bg-white px-3 py-2">
            <span className="block text-[10px] font-semibold uppercase text-slate-500">
              Settled Date
            </span>
            <span className="font-semibold text-slate-900">{lifecycle.settled_date || '—'}</span>
          </div>
          <div className="rounded-lg border border-emerald-200/80 bg-white px-3 py-2">
            <span className="block text-[10px] font-semibold uppercase text-slate-500">
              Settlement Ref
            </span>
            <span className="font-semibold text-slate-900 break-words">
              {lifecycle.settlement_ref || '—'}
            </span>
          </div>
          <div className="rounded-lg border border-emerald-200/80 bg-white px-3 py-2">
            <span className="block text-[10px] font-semibold uppercase text-slate-500">
              Settled By
            </span>
            <span className="font-semibold text-slate-900 break-words">
              {lifecycle.settled_by || '—'}
            </span>
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-slate-600">
          This mortgage file is currently <strong>Active</strong>. Client/loan settlement is tracked
          separately from fee payments — updating Amount Paid will not automatically settle this
          file.
        </p>
      )}

      {history.length > 0 && (
        <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
            <History className="h-3.5 w-3.5" />
            Settlement Audit Log ({history.length})
          </div>
          <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
            {history.map((ev) => (
              <div
                key={ev.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-[11px]"
              >
                <div className="space-y-0.5">
                  <span
                    className={`font-bold ${
                      ev.action === 'settle' ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {ev.action === 'settle' ? 'Marked as Settled' : 'Reopened to Active'}
                  </span>
                  <span className="text-slate-600">
                    {' '}
                    by <strong>{ev.actor_name}</strong>
                  </span>
                  {ev.settlement_ref && (
                    <span className="text-slate-500"> · Ref: {ev.settlement_ref}</span>
                  )}
                  {ev.reason && (
                    <span className="block text-slate-500 italic">Reason: {ev.reason}</span>
                  )}
                </div>
                <div className="text-right text-[10px] text-slate-500 tabular-nums">
                  <div>{ev.date || ev.recorded_at?.slice(0, 10) || '—'}</div>
                  {ev.due_balance_at_action !== undefined && (
                    <div>
                      Due Bal:{' '}
                      {ev.due_balance_at_action > 0
                        ? `UGX ${fmtAmount(ev.due_balance_at_action)}`
                        : 'Nil'}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
