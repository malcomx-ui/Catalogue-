import { extractBirthDateParts, formatCalendarIsoDate, formatHrBirthDate } from './dob';
import { getCurrentEatIsoDate } from './leavePolicy';

export type PersonalTaskUrgencyBucket = 'overdue' | 'due_today' | 'upcoming' | 'no_due_date';

export interface SortablePersonalTask {
  id: string;
  priority: 'URGENT' | 'HIGH' | 'MEDIUM' | string;
  title: string;
  caseCode?: string;
  assignee?: string;
  assigneeEmail?: string;
  branchName?: string;
  dueDate?: string | null;
  createdAt?: string | null;
  status: 'Todo' | 'In Progress' | 'Completed' | string;
}

export interface AnnotatedPersonalTask<T extends SortablePersonalTask = SortablePersonalTask> {
  task: T;
  bucket: PersonalTaskUrgencyBucket;
  dueIso: string | null;
  dueTimeMinutes: number | null;
  formattedDueDate: string;
  overdueDays: number;
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function priorityRank(priority?: string | null): number {
  const p = String(priority || '').trim().toUpperCase();
  if (p === 'URGENT' || p === 'CRITICAL') return 0;
  if (p === 'HIGH') return 1;
  if (p === 'MEDIUM' || p === 'NORMAL') return 2;
  return 3;
}

function addCalendarDaysToIso(isoDate: string, deltaDays: number): string {
  const parts = extractBirthDateParts(isoDate);
  if (!parts) return isoDate;
  const utc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays));
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function diffCalendarDaysIso(earlierIso: string, laterIso: string): number {
  const a = extractBirthDateParts(earlierIso);
  const b = extractBirthDateParts(laterIso);
  if (!a || !b) return 0;
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / (24 * 60 * 60 * 1000));
}

function extractTimeOfDayMinutes(raw: string): { minutes: number | null; label: string | null } {
  const ampmMatch = raw.match(/\b(\d{1,2}):(\d{2})\s*(AM|PM)\b/i);
  if (ampmMatch) {
    let hours = Number(ampmMatch[1]);
    const mins = Number(ampmMatch[2]);
    const meridiem = ampmMatch[3].toUpperCase();
    if (hours >= 1 && hours <= 12 && mins >= 0 && mins <= 59) {
      if (meridiem === 'PM' && hours !== 12) hours += 12;
      if (meridiem === 'AM' && hours === 12) hours = 0;
      const displayHour = Number(ampmMatch[1]);
      return {
        minutes: hours * 60 + mins,
        label: `${String(displayHour).padStart(2, '0')}:${String(mins).padStart(2, '0')} ${meridiem}`,
      };
    }
  }

  const time24Match = raw.match(/(?:T|\s)(\d{2}):(\d{2})(?::\d{2})?/);
  if (time24Match) {
    const hours = Number(time24Match[1]);
    const mins = Number(time24Match[2]);
    if (hours >= 0 && hours <= 23 && mins >= 0 && mins <= 59) {
      return {
        minutes: hours * 60 + mins,
        label: `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`,
      };
    }
  }

  return { minutes: null, label: null };
}

/**
 * Parses a task due-date string into a calendar ISO date (`YYYY-MM-DD`) in `Africa/Kampala` (EAT)
 * without UTC day-shift bugs. Supports ISO dates, `Today`/`Tomorrow`/`Yesterday`, `Nov 21, 2026`,
 * `21 Nov 2026`, and `DD/MM/YYYY`.
 */
export function parseTaskDueDateEat(
  rawDueDate: string | null | undefined,
  todayEatIso: string = getCurrentEatIsoDate()
): { dueIso: string | null; dueTimeMinutes: number | null; timeLabel: string | null } {
  const raw = String(rawDueDate || '').trim();
  if (!raw || /^(none|no due date|tbd|n\/a|-|—)$/i.test(raw)) {
    return { dueIso: null, dueTimeMinutes: null, timeLabel: null };
  }

  const { minutes: dueTimeMinutes, label: timeLabel } = extractTimeOfDayMinutes(raw);
  const lower = raw.toLowerCase();

  if (/\btoday\b/.test(lower)) {
    return { dueIso: todayEatIso, dueTimeMinutes, timeLabel };
  }
  if (/\btomorrow\b/.test(lower)) {
    return { dueIso: addCalendarDaysToIso(todayEatIso, 1), dueTimeMinutes, timeLabel };
  }
  if (/\byesterday\b/.test(lower)) {
    return { dueIso: addCalendarDaysToIso(todayEatIso, -1), dueTimeMinutes, timeLabel };
  }

  // Leading YYYY-MM-DD (direct string read avoids UTC shift)
  const isoParts = extractBirthDateParts(raw);
  if (isoParts) {
    return {
      dueIso: formatCalendarIsoDate(isoParts),
      dueTimeMinutes,
      timeLabel,
    };
  }

  // "Nov 21, 2026" or "November 21 2026"
  const mdyMatch = raw.match(/\b([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (mdyMatch) {
    const month = MONTH_NAME_MAP[mdyMatch[1].toLowerCase()];
    const day = Number(mdyMatch[2]);
    const year = Number(mdyMatch[3]);
    if (month && day >= 1 && day <= 31 && year >= 1900 && year <= 2200) {
      return {
        dueIso: formatCalendarIsoDate({ year, month, day }),
        dueTimeMinutes,
        timeLabel,
      };
    }
  }

  // "21 Nov 2026" or "21 November 2026"
  const dmyWordMatch = raw.match(/\b(\d{1,2})\s+([A-Za-z]+),?\s+(\d{4})\b/);
  if (dmyWordMatch) {
    const day = Number(dmyWordMatch[1]);
    const month = MONTH_NAME_MAP[dmyWordMatch[2].toLowerCase()];
    const year = Number(dmyWordMatch[3]);
    if (month && day >= 1 && day <= 31 && year >= 1900 && year <= 2200) {
      return {
        dueIso: formatCalendarIsoDate({ year, month, day }),
        dueTimeMinutes,
        timeLabel,
      };
    }
  }

  // "21/11/2026" or "21-11-2026"
  const dmySlashMatch = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmySlashMatch) {
    const day = Number(dmySlashMatch[1]);
    const month = Number(dmySlashMatch[2]);
    const year = Number(dmySlashMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return {
        dueIso: formatCalendarIsoDate({ year, month, day }),
        dueTimeMinutes,
        timeLabel,
      };
    }
  }

  return { dueIso: null, dueTimeMinutes: null, timeLabel: null };
}

function getCreationSortValue(task: SortablePersonalTask): number {
  if (task.createdAt) {
    const ms = Date.parse(task.createdAt);
    if (Number.isFinite(ms)) return ms;
  }
  const idMatch = String(task.id || '').match(/(\d{10,14})/);
  if (idMatch) {
    const n = Number(idMatch[1]);
    if (Number.isFinite(n)) return n;
  }
  return Number.MAX_SAFE_INTEGER;
}

/**
 * Formats a calendar ISO date safely (e.g., "28 Nov 2026") without UTC day shifts.
 */
export function formatCalendarDateReadable(isoDate: string | null | undefined): string {
  if (!isoDate) return 'Not recorded';
  const parts = extractBirthDateParts(isoDate);
  if (parts) {
    return formatHrBirthDate(parts, 'short');
  }
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return String(isoDate);
  return parsed.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Africa/Kampala',
  });
}

/**
 * Splits personal tasks into open tasks sorted strictly in `Africa/Kampala` (EAT) order:
 * 1. Overdue (due date < today EAT, ascending by due date so oldest overdue is first)
 * 2. Due Today (due date === today EAT, ordered by priority then due/creation time)
 * 3. Upcoming (due date > today EAT, ascending by due date)
 * 4. No Due Date (ordered by priority then creation time)
 * And visually separate completed tasks.
 */
export function partitionAndSortPersonalTasksEat<T extends SortablePersonalTask>(
  tasks: T[],
  todayEatIso: string = getCurrentEatIsoDate()
): {
  openTasks: AnnotatedPersonalTask<T>[];
  completedTasks: AnnotatedPersonalTask<T>[];
  counts: {
    overdue: number;
    dueToday: number;
    upcoming: number;
    noDueDate: number;
    openTotal: number;
    completedTotal: number;
  };
} {
  const openTasks: AnnotatedPersonalTask<T>[] = [];
  const completedTasks: AnnotatedPersonalTask<T>[] = [];

  for (const task of tasks) {
    const parsed = parseTaskDueDateEat(task.dueDate, todayEatIso);
    let bucket: PersonalTaskUrgencyBucket = 'no_due_date';
    let overdueDays = 0;

    if (parsed.dueIso) {
      if (parsed.dueIso < todayEatIso) {
        bucket = 'overdue';
        overdueDays = Math.max(1, diffCalendarDaysIso(parsed.dueIso, todayEatIso));
      } else if (parsed.dueIso === todayEatIso) {
        bucket = 'due_today';
      } else {
        bucket = 'upcoming';
      }
    }

    const baseDateLabel = parsed.dueIso ? formatCalendarDateReadable(parsed.dueIso) : 'No due date';
    const formattedDueDate =
      parsed.dueIso && parsed.timeLabel ? `${baseDateLabel} · ${parsed.timeLabel}` : baseDateLabel;

    const annotated: AnnotatedPersonalTask<T> = {
      task,
      bucket,
      dueIso: parsed.dueIso,
      dueTimeMinutes: parsed.dueTimeMinutes,
      formattedDueDate,
      overdueDays,
    };

    if (String(task.status || '').trim().toLowerCase() === 'completed') {
      completedTasks.push(annotated);
    } else {
      openTasks.push(annotated);
    }
  }

  const bucketOrder: Record<PersonalTaskUrgencyBucket, number> = {
    overdue: 0,
    due_today: 1,
    upcoming: 2,
    no_due_date: 3,
  };

  openTasks.sort((a, b) => {
    const bucketDiff = bucketOrder[a.bucket] - bucketOrder[b.bucket];
    if (bucketDiff !== 0) return bucketDiff;

    if (a.bucket === 'overdue') {
      // Oldest overdue first (ascending by due date), then due time, then priority
      const dateCmp = String(a.dueIso || '').localeCompare(String(b.dueIso || ''));
      if (dateCmp !== 0) return dateCmp;
      const timeA = a.dueTimeMinutes ?? Number.MAX_SAFE_INTEGER;
      const timeB = b.dueTimeMinutes ?? Number.MAX_SAFE_INTEGER;
      if (timeA !== timeB) return timeA - timeB;
      return priorityRank(a.task.priority) - priorityRank(b.task.priority);
    }

    if (a.bucket === 'due_today') {
      // Priority first, then due time, then creation time
      const prioDiff = priorityRank(a.task.priority) - priorityRank(b.task.priority);
      if (prioDiff !== 0) return prioDiff;
      const timeA = a.dueTimeMinutes ?? Number.MAX_SAFE_INTEGER;
      const timeB = b.dueTimeMinutes ?? Number.MAX_SAFE_INTEGER;
      if (timeA !== timeB) return timeA - timeB;
      return getCreationSortValue(a.task) - getCreationSortValue(b.task);
    }

    if (a.bucket === 'upcoming') {
      // Soonest upcoming first (ascending by due date), then due time, then priority
      const dateCmp = String(a.dueIso || '').localeCompare(String(b.dueIso || ''));
      if (dateCmp !== 0) return dateCmp;
      const timeA = a.dueTimeMinutes ?? Number.MAX_SAFE_INTEGER;
      const timeB = b.dueTimeMinutes ?? Number.MAX_SAFE_INTEGER;
      if (timeA !== timeB) return timeA - timeB;
      return priorityRank(a.task.priority) - priorityRank(b.task.priority);
    }

    // No due date: ordered by priority, then creation time
    const prioDiff = priorityRank(a.task.priority) - priorityRank(b.task.priority);
    if (prioDiff !== 0) return prioDiff;
    return getCreationSortValue(a.task) - getCreationSortValue(b.task);
  });

  // Completed tasks: most recent due date / creation first
  completedTasks.sort((a, b) => {
    if (a.dueIso && b.dueIso && a.dueIso !== b.dueIso) {
      return b.dueIso.localeCompare(a.dueIso);
    }
    return getCreationSortValue(b.task) - getCreationSortValue(a.task);
  });

  let overdue = 0;
  let dueToday = 0;
  let upcoming = 0;
  let noDueDate = 0;
  for (const item of openTasks) {
    if (item.bucket === 'overdue') overdue += 1;
    else if (item.bucket === 'due_today') dueToday += 1;
    else if (item.bucket === 'upcoming') upcoming += 1;
    else noDueDate += 1;
  }

  return {
    openTasks,
    completedTasks,
    counts: {
      overdue,
      dueToday,
      upcoming,
      noDueDate,
      openTotal: openTasks.length,
      completedTotal: completedTasks.length,
    },
  };
}
