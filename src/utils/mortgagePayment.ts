export interface MortgagePaymentHistoryEntry {
  id: string;
  date: string;
  amount: number;
  balance_after: number;
  cumulative_paid?: number;
  note?: string;
  recorded_by?: string;
  recorded_at?: string;
}

const MAX_PAYMENT_HISTORY_ENTRIES = 200;

export function toSafeMoneyAmount(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : 0;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/UGX|USH|SHS|,|\s+/gi, '').trim();
    if (!cleaned) return 0;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  return 0;
}

export function computeDueBalance(grandTotal: unknown, amountPaid: unknown): number {
  const grand = toSafeMoneyAmount(grandTotal);
  const paid = toSafeMoneyAmount(amountPaid);
  if (grand <= 0) return 0;
  const diff = grand - paid;
  return diff > 0 ? Math.round(diff * 100) / 100 : 0;
}

export function formatDueBalance(dueBalance: unknown): string {
  const numeric = typeof dueBalance === 'number' ? dueBalance : Number(dueBalance);
  if (!Number.isFinite(numeric) || numeric <= 0) return 'Nil';
  return `UGX ${Math.round(numeric).toLocaleString()}`;
}

export function formatDueBalanceCompact(dueBalance: unknown): string {
  const numeric = typeof dueBalance === 'number' ? dueBalance : Number(dueBalance);
  if (!Number.isFinite(numeric) || numeric <= 0) return 'Nil';
  return Math.round(numeric).toLocaleString();
}

export function deriveMortgagePaymentStatus(
  amountPaid: unknown,
  grandTotal: unknown,
  fallbackStatus?: unknown,
  dateOfPayment?: unknown
): 'Paid' | 'Partially Paid' | 'Unpaid' {
  const paid = toSafeMoneyAmount(amountPaid);
  const grand = toSafeMoneyAmount(grandTotal);
  const due = computeDueBalance(grand, paid);

  if (grand > 0) {
    if (paid > 0 && due <= 0) return 'Paid';
    if (paid > 0 && due > 0) return 'Partially Paid';
  } else if (paid > 0) {
    return 'Paid';
  }

  const raw = String(fallbackStatus || '').trim().toLowerCase();
  if (raw === 'paid' || raw === 'fully paid' || raw === 'settled') return 'Paid';
  if (raw === 'partially paid' || raw === 'partial' || raw === 'partly paid') return 'Partially Paid';
  if (raw === 'unpaid' || raw === 'pending' || raw === 'not paid') return 'Unpaid';

  if (String(dateOfPayment || '').trim() && paid > 0) {
    return due <= 0 ? 'Paid' : 'Partially Paid';
  }
  return 'Unpaid';
}

export function deriveStrictPaymentStatusFromAmounts(
  amountPaid: unknown,
  grandTotal: unknown
): 'Paid' | 'Partially Paid' | 'Unpaid' {
  const paid = toSafeMoneyAmount(amountPaid);
  const grand = toSafeMoneyAmount(grandTotal);
  if (paid <= 0) return 'Unpaid';
  if (grand > 0 && paid < grand) return 'Partially Paid';
  return 'Paid';
}

function sanitizeShortText(value: unknown, maxLen: number): string | undefined {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  return text.slice(0, maxLen);
}

export function createPaymentHistoryId(): string {
  return `pay_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function getTodayIsoDate(): string {
  return new Date().toISOString().split('T')[0];
}

export function normalizePaymentHistory(
  rawHistory: unknown,
  grandTotal: unknown,
  totalAmountPaid?: unknown
): MortgagePaymentHistoryEntry[] {
  let source: unknown[] = [];
  if (Array.isArray(rawHistory)) {
    source = rawHistory;
  } else if (typeof rawHistory === 'string' && rawHistory.trim()) {
    try {
      const parsed = JSON.parse(rawHistory);
      if (Array.isArray(parsed)) source = parsed;
    } catch {
      source = [];
    }
  }

  const grand = toSafeMoneyAmount(grandTotal);
  const cleaned: Array<{
    id: string;
    date: string;
    amount: number;
    note?: string;
    recorded_by?: string;
    recorded_at?: string;
  }> = [];

  for (const item of source.slice(0, MAX_PAYMENT_HISTORY_ENTRIES)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const amount = toSafeMoneyAmount(obj.amount ?? obj.partial_amount ?? obj.amount_paid);
    if (amount <= 0) continue;

    const date = sanitizeShortText(obj.date ?? obj.payment_date ?? obj.date_of_payment, 32) || '';
    const id = sanitizeShortText(obj.id, 64) || createPaymentHistoryId();
    const note = sanitizeShortText(obj.note ?? obj.reference ?? obj.remarks, 240);
    const recorded_by = sanitizeShortText(obj.recorded_by, 120);
    const recorded_at = sanitizeShortText(obj.recorded_at, 64);

    cleaned.push({ id, date, amount, note, recorded_by, recorded_at });
  }

  const sumHistory = cleaned.reduce((acc, entry) => acc + entry.amount, 0);
  const totalPaid = totalAmountPaid !== undefined ? toSafeMoneyAmount(totalAmountPaid) : sumHistory;
  const priorUnitemizedPaid = totalPaid > sumHistory ? totalPaid - sumHistory : 0;

  let runningPaid = priorUnitemizedPaid;
  return cleaned.map((entry) => {
    runningPaid += entry.amount;
    const balanceAfter = computeDueBalance(grand, runningPaid);
    return {
      ...entry,
      cumulative_paid: Math.round(runningPaid * 100) / 100,
      balance_after: balanceAfter,
    };
  });
}

export function extractRecordPaymentHistory(record: any): MortgagePaymentHistoryEntry[] {
  if (!record || typeof record !== 'object') return [];
  let metaObj: Record<string, unknown> = {};
  if (record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)) {
    metaObj = record.metadata as Record<string, unknown>;
  } else if (typeof record.metadata === 'string' && record.metadata.trim()) {
    try {
      const parsed = JSON.parse(record.metadata);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        metaObj = parsed as Record<string, unknown>;
      }
    } catch {
      metaObj = {};
    }
  }

  const rawHistory = metaObj.payment_history ?? record.payment_history;
  return normalizePaymentHistory(rawHistory, record.grand_total, record.amount_paid);
}

export function getLatestPaymentDate(
  history: MortgagePaymentHistoryEntry[],
  fallbackDate?: string
): string {
  const dated = history
    .map((entry) => String(entry.date || '').trim())
    .filter(Boolean);
  if (dated.length === 0) return String(fallbackDate || '').trim();
  const isoDates = dated.filter((d) => /^\d{4}-\d{2}-\d{2}/.test(d));
  if (isoDates.length === dated.length) {
    return [...isoDates].sort().pop() || String(fallbackDate || '').trim();
  }
  return dated[dated.length - 1] || String(fallbackDate || '').trim();
}

export interface ReconcilePaymentHistoryInput {
  existingHistory: MortgagePaymentHistoryEntry[];
  previousAmountPaid: number;
  previousDateOfPayment?: string;
  nextAmountPaid: number;
  grandTotal: number;
  dateOfPayment?: string;
  recordedBy?: string;
  note?: string;
}

export function reconcilePaymentHistoryOnSave(
  input: ReconcilePaymentHistoryInput
): MortgagePaymentHistoryEntry[] {
  const grand = toSafeMoneyAmount(input.grandTotal);
  const prevPaid = toSafeMoneyAmount(input.previousAmountPaid);
  const nextPaid = toSafeMoneyAmount(input.nextAmountPaid);
  const baseHistory = normalizePaymentHistory(input.existingHistory, grand);
  const historySum = baseHistory.reduce((acc, entry) => acc + entry.amount, 0);

  if (nextPaid <= 0) {
    return [];
  }

  // If itemized history already matches nextAmountPaid (within 1 UGX rounding), just recompute balances
  if (Math.abs(historySum - nextPaid) < 1 && baseHistory.length > 0) {
    return normalizePaymentHistory(baseHistory, grand, nextPaid);
  }

  const working = [...baseHistory];

  // If record had a prior payment before itemized tracking existed, preserve it as baseline
  if (working.length === 0 && prevPaid > 0 && nextPaid > prevPaid) {
    working.push({
      id: createPaymentHistoryId(),
      date: String(input.previousDateOfPayment || '').trim(),
      amount: prevPaid,
      balance_after: computeDueBalance(grand, prevPaid),
      note: 'Prior recorded payment',
      recorded_by: sanitizeShortText(input.recordedBy, 120),
      recorded_at: new Date().toISOString(),
    });
  }

  const updatedSum = working.reduce((acc, entry) => acc + entry.amount, 0);

  if (nextPaid > updatedSum) {
    const delta = Math.round((nextPaid - updatedSum) * 100) / 100;
    const dueAfter = computeDueBalance(grand, nextPaid);
    const defaultNote =
      input.note?.trim() ||
      (dueAfter <= 0 && grand > 0
        ? working.length > 0
          ? 'Final balance payment'
          : 'Full payment'
        : 'Partial payment');
    working.push({
      id: createPaymentHistoryId(),
      date: String(input.dateOfPayment || '').trim() || getTodayIsoDate(),
      amount: delta,
      balance_after: dueAfter,
      note: defaultNote,
      recorded_by: sanitizeShortText(input.recordedBy, 120),
      recorded_at: new Date().toISOString(),
    });
  } else if (nextPaid < updatedSum && working.length === 1) {
    // Single payment entry edited downward to fix an input mistake
    working[0] = {
      ...working[0],
      amount: nextPaid,
      date: String(input.dateOfPayment || '').trim() || working[0].date,
      balance_after: computeDueBalance(grand, nextPaid),
    };
  }

  return normalizePaymentHistory(working, grand, nextPaid);
}
