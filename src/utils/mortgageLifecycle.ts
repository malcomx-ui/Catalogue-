export type MortgageFileLifecycleStatus = 'active' | 'settled';
export type MortgageLifecycleFilter = 'active' | 'settled' | 'all';

export interface MortgageLifecycleEvent {
  id: string;
  action: 'settle' | 'reopen';
  from_status?: MortgageFileLifecycleStatus;
  to_status?: MortgageFileLifecycleStatus;
  date?: string;
  settlement_ref?: string;
  actor_name: string;
  actor_email?: string;
  actor_role?: string;
  reason?: string;
  due_balance_at_action?: number;
  recorded_at: string;
}

export interface MortgageLifecycleState {
  file_lifecycle_status: MortgageFileLifecycleStatus;
  settled_date: string;
  settlement_ref: string;
  settled_by: string;
  lifecycle_history: MortgageLifecycleEvent[];
}

const MAX_LIFECYCLE_HISTORY = 100;

function sanitizeText(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function parseMetaSafe(raw: unknown): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, any>) : {};
}

export function normalizeMortgageLifecycleStatus(raw: unknown): MortgageFileLifecycleStatus {
  const val = String(raw ?? '').trim().toLowerCase();
  return val === 'settled' ? 'settled' : 'active';
}

export function normalizeMortgageLifecycleFilter(
  raw: unknown,
  fallback: MortgageLifecycleFilter = 'active'
): MortgageLifecycleFilter {
  const val = String(raw ?? '').trim().toLowerCase();
  if (val === 'active') return 'active';
  if (val === 'settled') return 'settled';
  if (val === 'all') return 'all';
  return fallback;
}

export function normalizeLifecycleHistory(raw: unknown): MortgageLifecycleEvent[] {
  let source: unknown[] = [];
  if (Array.isArray(raw)) {
    source = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) source = parsed;
    } catch {
      source = [];
    }
  }

  const out: MortgageLifecycleEvent[] = [];
  for (const item of source.slice(0, MAX_LIFECYCLE_HISTORY)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const actionRaw = String(obj.action ?? '').trim().toLowerCase();
    const action: 'settle' | 'reopen' | null =
      actionRaw === 'settle' || actionRaw === 'settled'
        ? 'settle'
        : actionRaw === 'reopen' || actionRaw === 'reopened'
          ? 'reopen'
          : null;
    if (!action) continue;
    const dueNum = Number(obj.due_balance_at_action);
    const dateVal = sanitizeText(obj.date ?? obj.settled_date, 32);
    const refVal = sanitizeText(obj.settlement_ref, 160);
    const reasonVal = sanitizeText(obj.reason, 300);
    const actorEmail = sanitizeText(obj.actor_email, 160);
    const actorRole = sanitizeText(obj.actor_role, 120);
    out.push({
      id: sanitizeText(obj.id, 64) || `lc_${out.length + 1}`,
      action,
      ...(obj.from_status
        ? { from_status: normalizeMortgageLifecycleStatus(obj.from_status) }
        : {}),
      ...(obj.to_status
        ? { to_status: normalizeMortgageLifecycleStatus(obj.to_status) }
        : {}),
      ...(dateVal ? { date: dateVal } : {}),
      ...(refVal ? { settlement_ref: refVal } : {}),
      actor_name: sanitizeText(obj.actor_name ?? obj.by, 120) || 'Authorized Staff',
      ...(actorEmail ? { actor_email: actorEmail } : {}),
      ...(actorRole ? { actor_role: actorRole } : {}),
      ...(reasonVal ? { reason: reasonVal } : {}),
      ...(Number.isFinite(dueNum) && dueNum >= 0
        ? { due_balance_at_action: Math.round(dueNum * 100) / 100 }
        : {}),
      recorded_at: sanitizeText(obj.recorded_at ?? obj.at, 64) || '',
    });
  }
  return out;
}

export function extractMortgageLifecycleState(record: any): MortgageLifecycleState {
  const meta = parseMetaSafe(record?.metadata);
  const rawStatus =
    record?.file_lifecycle_status !== undefined &&
    record?.file_lifecycle_status !== null &&
    String(record.file_lifecycle_status).trim() !== ''
      ? record.file_lifecycle_status
      : meta.file_lifecycle_status;
  const status = normalizeMortgageLifecycleStatus(rawStatus);
  const settledDate = sanitizeText(record?.settled_date ?? meta.settled_date, 32);
  const settlementRef = sanitizeText(record?.settlement_ref ?? meta.settlement_ref, 160);
  const settledBy = sanitizeText(record?.settled_by ?? meta.settled_by, 120);
  const lifecycleHistory = normalizeLifecycleHistory(
    meta.lifecycle_history ?? record?.lifecycle_history
  );

  return {
    file_lifecycle_status: status,
    settled_date: status === 'settled' ? settledDate : settledDate,
    settlement_ref: settlementRef,
    settled_by: settledBy,
    lifecycle_history: lifecycleHistory,
  };
}

export function matchesMortgageLifecycleFilter(
  record: any,
  filter?: MortgageLifecycleFilter | string
): boolean {
  const normalizedFilter = normalizeMortgageLifecycleFilter(filter ?? 'all');
  if (normalizedFilter === 'all') return true;
  const status = extractMortgageLifecycleState(record).file_lifecycle_status;
  return status === normalizedFilter;
}

export function createLifecycleEventId(): string {
  return `lc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function sanitizeSettlementPayload(input: {
  settled_date?: unknown;
  settlement_ref?: unknown;
  settled_by?: unknown;
  reason?: unknown;
}): {
  settled_date: string;
  settlement_ref: string;
  settled_by: string;
  reason: string;
} {
  return {
    settled_date:
      sanitizeText(input.settled_date, 32) || new Date().toISOString().slice(0, 10),
    settlement_ref: sanitizeText(input.settlement_ref, 160),
    settled_by: sanitizeText(input.settled_by, 120),
    reason: sanitizeText(input.reason, 300),
  };
}
