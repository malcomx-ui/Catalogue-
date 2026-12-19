import React, { useState, useMemo } from 'react';
import { Plus, Trash2, History, CheckCircle2 } from 'lucide-react';
import {
  MortgagePaymentHistoryEntry,
  computeDueBalance,
  createPaymentHistoryId,
  formatDueBalance,
  getLatestPaymentDate,
  getTodayIsoDate,
  normalizePaymentHistory,
  toSafeMoneyAmount,
} from '../../../utils/mortgagePayment';

export interface PartialPaymentTrackerProps {
  grandTotal: number;
  amountPaid: number;
  dateOfPayment: string;
  paymentStatusLabel: string;
  paymentHistory: MortgagePaymentHistoryEntry[];
  disabled?: boolean;
  recordedBy?: string;
  onPaymentStateChange: (next: {
    paymentHistory: MortgagePaymentHistoryEntry[];
    amountPaid: number;
    dateOfPayment: string;
    dueBalance: number;
  }) => void;
}

export const PartialPaymentTracker: React.FC<PartialPaymentTrackerProps> = ({
  grandTotal,
  amountPaid,
  dateOfPayment,
  paymentStatusLabel,
  paymentHistory,
  disabled = false,
  recordedBy,
  onPaymentStateChange,
}) => {
  const [partialDate, setPartialDate] = useState<string>(() => getTodayIsoDate());
  const [partialAmount, setPartialAmount] = useState<string>('');
  const [partialNote, setPartialNote] = useState<string>('');
  const [localError, setLocalError] = useState<string | null>(null);

  const dueBalance = useMemo(
    () => computeDueBalance(grandTotal, amountPaid),
    [grandTotal, amountPaid]
  );

  const normalizedHistory = useMemo(
    () => normalizePaymentHistory(paymentHistory, grandTotal, amountPaid),
    [paymentHistory, grandTotal, amountPaid]
  );

  const handleAddPartialPayment = () => {
    setLocalError(null);
    const parsedAmt = toSafeMoneyAmount(partialAmount);
    if (parsedAmt <= 0) {
      setLocalError('Enter a partial payment amount greater than 0.');
      return;
    }

    const effectiveDate = partialDate.trim() || getTodayIsoDate();
    const working: MortgagePaymentHistoryEntry[] = [...paymentHistory];

    // If prior lump-sum payments existed before itemized tracking, record a baseline entry first
    const existingSum = working.reduce((sum, item) => sum + toSafeMoneyAmount(item.amount), 0);
    if (working.length === 0 && amountPaid > 0) {
      working.push({
        id: createPaymentHistoryId(),
        date: String(dateOfPayment || '').trim(),
        amount: amountPaid,
        balance_after: computeDueBalance(grandTotal, amountPaid),
        note: 'Prior recorded payment',
        recorded_by: recordedBy?.trim() || undefined,
        recorded_at: new Date().toISOString(),
      });
    } else if (working.length > 0 && amountPaid > existingSum + 0.5) {
      const priorDiff = Math.round((amountPaid - existingSum) * 100) / 100;
      working.unshift({
        id: createPaymentHistoryId(),
        date: String(dateOfPayment || '').trim(),
        amount: priorDiff,
        balance_after: computeDueBalance(grandTotal, priorDiff),
        note: 'Prior recorded payment',
        recorded_by: recordedBy?.trim() || undefined,
        recorded_at: new Date().toISOString(),
      });
    }

    const nextTotalPaid =
      Math.round(
        (working.reduce((sum, item) => sum + toSafeMoneyAmount(item.amount), 0) + parsedAmt) * 100
      ) / 100;
    const nextDue = computeDueBalance(grandTotal, nextTotalPaid);

    working.push({
      id: createPaymentHistoryId(),
      date: effectiveDate,
      amount: parsedAmt,
      balance_after: nextDue,
      note:
        partialNote.trim() ||
        (nextDue <= 0 && grandTotal > 0 ? 'Final balance payment' : 'Partial payment'),
      recorded_by: recordedBy?.trim() || undefined,
      recorded_at: new Date().toISOString(),
    });

    const recomputed = normalizePaymentHistory(working, grandTotal, nextTotalPaid);
    const syncedDate = getLatestPaymentDate(recomputed, effectiveDate);

    onPaymentStateChange({
      paymentHistory: recomputed,
      amountPaid: nextTotalPaid,
      dateOfPayment: syncedDate,
      dueBalance: nextDue,
    });

    setPartialAmount('');
    setPartialNote('');
  };

  const handleEditEntry = (
    entryId: string,
    patch: Partial<Pick<MortgagePaymentHistoryEntry, 'date' | 'amount' | 'note'>>
  ) => {
    const updated = paymentHistory.map((item) => {
      if (item.id !== entryId) return item;
      return {
        ...item,
        ...patch,
      };
    });
    const nextTotalPaid =
      Math.round(
        updated.reduce((sum, item) => sum + toSafeMoneyAmount(item.amount), 0) * 100
      ) / 100;
    const recomputed = normalizePaymentHistory(updated, grandTotal, nextTotalPaid);
    const nextDue = computeDueBalance(grandTotal, nextTotalPaid);
    const syncedDate = getLatestPaymentDate(recomputed, dateOfPayment);

    onPaymentStateChange({
      paymentHistory: recomputed,
      amountPaid: nextTotalPaid,
      dateOfPayment: syncedDate,
      dueBalance: nextDue,
    });
  };

  const handleDeleteEntry = (entryId: string) => {
    const remaining = paymentHistory.filter((item) => item.id !== entryId);
    const nextTotalPaid =
      Math.round(
        remaining.reduce((sum, item) => sum + toSafeMoneyAmount(item.amount), 0) * 100
      ) / 100;
    const recomputed = normalizePaymentHistory(remaining, grandTotal, nextTotalPaid);
    const nextDue = computeDueBalance(grandTotal, nextTotalPaid);
    const syncedDate = remaining.length > 0 ? getLatestPaymentDate(recomputed, '') : '';

    onPaymentStateChange({
      paymentHistory: recomputed,
      amountPaid: nextTotalPaid,
      dateOfPayment: syncedDate,
      dueBalance: nextDue,
    });
  };

  return (
    <div className="pt-3 border-t border-slate-200 dark:border-slate-700/80 space-y-3">
      {/* Live Due Balance Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Due Bal
          </span>
          {dueBalance <= 0 ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Nil
            </span>
          ) : (
            <span className="font-mono tabular-nums text-sm font-bold text-amber-700 dark:text-amber-300">
              {formatDueBalance(dueBalance)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 text-[11px] text-slate-600 dark:text-slate-300">
          <span>
            Status:{' '}
            <strong
              className={
                paymentStatusLabel === 'Paid'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : paymentStatusLabel === 'Partially Paid'
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-rose-700 dark:text-rose-400'
              }
            >
              {paymentStatusLabel}
            </strong>
          </span>
          {normalizedHistory.length > 0 && (
            <span className="text-slate-400 dark:text-slate-500">
              {normalizedHistory.length} payment{normalizedHistory.length === 1 ? '' : 's'} logged
            </span>
          )}
        </div>
      </div>

      {/* Quick Record Partial Payment Controls */}
      {!disabled && (
        <div className="rounded-xl bg-blue-50/50 dark:bg-blue-950/20 border border-blue-200/70 dark:border-blue-900/50 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-blue-900 dark:text-blue-200">
              <History className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Record Partial / Instalment Payment</span>
            </div>
            {dueBalance > 0 && (
              <button
                type="button"
                onClick={() => {
                  setPartialAmount(String(dueBalance));
                  setLocalError(null);
                }}
                className="text-[11px] font-semibold text-blue-700 dark:text-blue-300 hover:underline"
              >
                Fill Due Bal ({dueBalance.toLocaleString()})
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
            <div className="sm:col-span-3">
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Payment Date
              </label>
              <input
                type="date"
                value={partialDate}
                onChange={(e) => setPartialDate(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs tabular-nums text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Partial Amount (UGX)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                placeholder={dueBalance > 0 ? String(dueBalance) : '0'}
                value={partialAmount}
                onChange={(e) => {
                  setPartialAmount(e.target.value);
                  if (localError) setLocalError(null);
                }}
                className="w-full text-right bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-4">
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Reference / Note (optional)
              </label>
              <input
                type="text"
                maxLength={240}
                placeholder="e.g. Receipt # / Bank transfer"
                value={partialNote}
                onChange={(e) => setPartialNote(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <button
                type="button"
                onClick={handleAddPartialPayment}
                className="w-full inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>
          </div>

          {localError && (
            <p className="text-[11px] text-rose-600 dark:text-rose-400 font-medium">
              {localError}
            </p>
          )}
        </div>
      )}

      {/* Editable Payment History Ledger */}
      {normalizedHistory.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-900">
          <div className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
            <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider">
              Payment History ({normalizedHistory.length})
            </span>
            <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
              Total Logged: UGX{' '}
              {normalizedHistory
                .reduce((acc, item) => acc + item.amount, 0)
                .toLocaleString()}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700">
                  <th className="px-2.5 py-1.5 font-semibold w-8">#</th>
                  <th className="px-2.5 py-1.5 font-semibold w-32">Payment Date</th>
                  <th className="px-2.5 py-1.5 font-semibold text-right w-36">Partial Amount</th>
                  <th className="px-2.5 py-1.5 font-semibold text-right w-32">Balance After</th>
                  <th className="px-2.5 py-1.5 font-semibold">Reference / Note</th>
                  {!disabled && <th className="px-2 py-1.5 w-8"></th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {normalizedHistory.map((entry, idx) => (
                  <tr key={entry.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="px-2.5 py-1.5 font-mono text-slate-400">{idx + 1}</td>
                    <td className="px-2.5 py-1.5">
                      {disabled ? (
                        <span className="tabular-nums text-slate-700 dark:text-slate-200">
                          {entry.date || '—'}
                        </span>
                      ) : (
                        <input
                          type="date"
                          value={entry.date ? entry.date.slice(0, 10) : ''}
                          onChange={(e) => handleEditEntry(entry.id, { date: e.target.value })}
                          className="w-full bg-transparent border border-slate-200 dark:border-slate-700 rounded px-1.5 py-0.5 text-[11px] tabular-nums text-slate-800 dark:text-slate-100 focus:ring-1 focus:ring-blue-500 focus:outline-none"
                        />
                      )}
                    </td>
                    <td className="px-2.5 py-1.5 text-right">
                      {disabled ? (
                        <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                          UGX {entry.amount.toLocaleString()}
                        </span>
                      ) : (
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={entry.amount}
                          onChange={(e) =>
                            handleEditEntry(entry.id, {
                              amount: toSafeMoneyAmount(e.target.value),
                            })
                          }
                          className="w-full text-right bg-transparent border border-slate-200 dark:border-slate-700 rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums font-semibold text-slate-900 dark:text-white focus:ring-1 focus:ring-blue-500 focus:outline-none"
                        />
                      )}
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                      {entry.balance_after <= 0 ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                          Nil
                        </span>
                      ) : (
                        <span className="text-amber-700 dark:text-amber-300">
                          {formatDueBalance(entry.balance_after)}
                        </span>
                      )}
                    </td>
                    <td className="px-2.5 py-1.5">
                      {disabled ? (
                        <span className="text-slate-600 dark:text-slate-300">
                          {entry.note || '—'}
                        </span>
                      ) : (
                        <input
                          type="text"
                          maxLength={240}
                          value={entry.note || ''}
                          onChange={(e) => handleEditEntry(entry.id, { note: e.target.value })}
                          placeholder="—"
                          className="w-full bg-transparent border border-slate-200 dark:border-slate-700 rounded px-1.5 py-0.5 text-[11px] text-slate-700 dark:text-slate-200 focus:ring-1 focus:ring-blue-500 focus:outline-none"
                        />
                      )}
                    </td>
                    {!disabled && (
                      <td className="px-2 py-1.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteEntry(entry.id)}
                          title="Remove payment entry"
                          className="p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export interface PaymentHistoryDetailsSectionProps {
  grandTotal: number;
  amountPaid: number;
  dueBalance: number;
  dateOfPayment?: string;
  paymentHistory: MortgagePaymentHistoryEntry[];
  formatDate?: (val?: string) => string;
}

export const PaymentHistoryDetailsSection: React.FC<PaymentHistoryDetailsSectionProps> = ({
  grandTotal,
  amountPaid,
  dueBalance,
  dateOfPayment,
  paymentHistory,
  formatDate,
}) => {
  const normalizedHistory = useMemo(
    () => normalizePaymentHistory(paymentHistory, grandTotal, amountPaid),
    [paymentHistory, grandTotal, amountPaid]
  );

  const renderDate = (val?: string) => {
    if (!val) return '—';
    return formatDate ? formatDate(val) : val;
  };

  return (
    <div className="bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-200 dark:border-slate-700/80 p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
          <History className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
          <span>Payment History &amp; Due Balance</span>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-slate-500 dark:text-slate-400 font-medium">Due Bal:</span>
          {dueBalance <= 0 ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
              <CheckCircle2 className="w-3 h-3" />
              Nil
            </span>
          ) : (
            <span className="font-mono tabular-nums font-bold text-amber-700 dark:text-amber-300">
              {formatDueBalance(dueBalance)}
            </span>
          )}
        </div>
      </div>

      {normalizedHistory.length > 0 ? (
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-900">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100/80 dark:bg-slate-800 text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700">
                <th className="px-2.5 py-1.5 font-semibold w-8">#</th>
                <th className="px-2.5 py-1.5 font-semibold">Payment Date</th>
                <th className="px-2.5 py-1.5 font-semibold text-right">Partial Amount</th>
                <th className="px-2.5 py-1.5 font-semibold text-right">Balance After Payment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {normalizedHistory.map((entry, idx) => (
                <tr key={entry.id}>
                  <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-400">
                    {idx + 1}
                  </td>
                  <td className="px-2.5 py-1.5">
                    <div className="font-medium text-slate-800 dark:text-slate-100 tabular-nums">
                      {renderDate(entry.date)}
                    </div>
                    {(entry.note || entry.recorded_by) && (
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 leading-tight mt-0.5">
                        {entry.note}
                        {entry.note && entry.recorded_by ? ' • ' : ''}
                        {entry.recorded_by ? `By ${entry.recorded_by}` : ''}
                      </div>
                    )}
                  </td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-bold text-slate-900 dark:text-white whitespace-nowrap">
                    UGX {entry.amount.toLocaleString()}
                  </td>
                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                    {entry.balance_after <= 0 ? (
                      <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                        Nil
                      </span>
                    ) : (
                      <span className="text-amber-700 dark:text-amber-300">
                        {formatDueBalance(entry.balance_after)}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : amountPaid > 0 ? (
        <div className="text-xs text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <span>
            Paid <strong className="font-mono text-slate-900 dark:text-white">UGX {amountPaid.toLocaleString()}</strong>
            {dateOfPayment ? ` on ${renderDate(dateOfPayment)}` : ''}.
          </span>
          <span className="font-mono font-semibold">
            Balance:{' '}
            {dueBalance <= 0 ? (
              <span className="text-emerald-600 dark:text-emerald-400 font-bold">Nil</span>
            ) : (
              <span className="text-amber-700 dark:text-amber-300">{formatDueBalance(dueBalance)}</span>
            )}
          </span>
        </div>
      ) : (
        <div className="text-xs text-slate-500 dark:text-slate-400 italic">
          No payments recorded yet.
        </div>
      )}
    </div>
  );
};
