import { isHrManagerUser, type ActiveUser } from '../lib/hrSupabase';
import { readCachedUnifiedDirectory } from '../lib/staffDirectory';
import { showCleanMessage } from './notification';
import {
  computeEatBirthdayStatus,
  getEatDateParts,
  getOrLoadMonthlyStaffBirthdays,
} from './monthlyBirthdayCache';

export const BIRTHDAY_ALERT_WINDOW_DAYS = 3;
export const STAFF_BIRTHDAYS_UPDATED_EVENT = 'mk_staff_birthdays_updated';

export interface BirthdayCelebrantPopupPayload {
  id: string;
  name: string;
}

type CelebrantPopupListener = (payload: BirthdayCelebrantPopupPayload) => void;
const celebrantPopupListeners = new Set<CelebrantPopupListener>();
const shownCelebrantPopupKeysMemory = new Set<string>();

export function subscribeToBirthdayCelebrantPopup(
  listener: CelebrantPopupListener
): () => void {
  celebrantPopupListeners.add(listener);
  return () => {
    celebrantPopupListeners.delete(listener);
  };
}

export function triggerBirthdayCelebrantPopup(name: string): void {
  const cleanName = String(name || '').trim() || 'Friend';
  const payload: BirthdayCelebrantPopupPayload = {
    id: `bday-popup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
  };
  celebrantPopupListeners.forEach((listener) => {
    try {
      listener(payload);
    } catch {
      // Ignore listener errors
    }
  });
}

export interface BirthdayProximity {
  label: string;
  formattedDate: string;
  isToday: boolean;
  isWithinWindow: boolean;
  daysUntil: number;
}

export interface UpcomingBirthdayRecord {
  id: string;
  name: string;
  email?: string | null;
  role: string;
  dob: string;
  proximity: BirthdayProximity;
}

/**
 * Computes exact days until a staff member's next birthday in EAT (`Africa/Kampala`)
 * without UTC/local day-or-month shift bugs. Handles Feb 29 cleanly in non-leap years.
 */
export function computeBirthdayProximity(
  dob?: string | null,
  windowDays: number = BIRTHDAY_ALERT_WINDOW_DAYS
): BirthdayProximity {
  const status = computeEatBirthdayStatus(dob, windowDays);
  return {
    label: status.label,
    formattedDate: status.formattedDate,
    isToday: status.isToday,
    isWithinWindow: status.isWithinWindow,
    daysUntil: status.daysUntil,
  };
}

export { isHrManagerUser };

/**
 * Returns true if the current user matches the staff member celebrating their birthday.
 */
export function isBirthdayCelebrantUser(
  user: ActiveUser | null | undefined,
  celebrant: { id?: string | null; email?: string | null; name?: string | null }
): boolean {
  if (!user) return false;

  const userId = String(user.id || '').trim().toLowerCase();
  const celebId = String(celebrant.id || '').trim().toLowerCase();
  if (userId && celebId && userId === celebId) return true;

  const userEmail = String(user.email || '').trim().toLowerCase();
  const celebEmail = String(celebrant.email || '').trim().toLowerCase();
  if (userEmail && celebEmail && userEmail === celebEmail) return true;

  const userName = String(user.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const celebName = String(celebrant.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (userName && celebName && userName === celebName) return true;

  return false;
}

export function emitStaffBirthdaysUpdated(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(STAFF_BIRTHDAYS_UPDATED_EVENT));
  } catch {
    // Ignore custom event errors
  }
}

function wasBirthdayToastAlreadyShown(storageKey: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(storageKey) === '1';
  } catch {
    return false;
  }
}

function markBirthdayToastShown(storageKey: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(storageKey, '1');
  } catch {
    // Ignore storage errors
  }
}

function getCelebrantPopupDailyKeys(
  todayIso: string,
  user: { id?: string | null; email?: string | null }
): string[] {
  const keys: string[] = [];
  const cleanEmail = String(user.email || '').trim().toLowerCase();
  const cleanId = String(user.id || '').trim().toLowerCase();
  if (cleanEmail) keys.push(`mk_birthday_celebrant_popup_v1_${todayIso}_email:${cleanEmail}`);
  if (cleanId) keys.push(`mk_birthday_celebrant_popup_v1_${todayIso}_id:${cleanId}`);
  if (keys.length === 0) keys.push(`mk_birthday_celebrant_popup_v1_${todayIso}_staff`);
  return keys;
}

function wasCelebrantPopupShownToday(
  todayIso: string,
  user: { id?: string | null; email?: string | null }
): boolean {
  const keys = getCelebrantPopupDailyKeys(todayIso, user);
  if (keys.some((k) => shownCelebrantPopupKeysMemory.has(k))) return true;
  if (typeof window === 'undefined') return false;
  try {
    return keys.some((k) => window.localStorage.getItem(k) === '1');
  } catch {
    return false;
  }
}

function markCelebrantPopupShownToday(
  todayIso: string,
  user: { id?: string | null; email?: string | null }
): void {
  const keys = getCelebrantPopupDailyKeys(todayIso, user);
  keys.forEach((k) => shownCelebrantPopupKeysMemory.add(k));
  if (typeof window === 'undefined') return;
  try {
    keys.forEach((k) => window.localStorage.setItem(k, '1'));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Reads firm staff birthdays from the monthly `YYYY-MM` birthday cache (`mk_monthly_staff_birthdays_${YYYY}-${MM}`),
 * identifies birthdays within 3 days (0–3 days) in EAT, and fires system-wide notification toasts
 * specifically alerting the HR Manager and the birthday person without redundant PocketBase fetches.
 */
export async function checkAndTriggerUpcomingBirthdayToasts(params: {
  currentUser?: (ActiveUser & { roleTitle?: string | null; jobTitle?: string | null; department?: string | null }) | null;
  availableUsers?: Array<any>;
}): Promise<UpcomingBirthdayRecord[]> {
  const { currentUser, availableUsers = [] } = params;
  if (!currentUser) return [];

  const isHrManager = isHrManagerUser(currentUser);
  const monthlyPayload = await getOrLoadMonthlyStaffBirthdays({
    fallbackUsers: availableUsers,
  });

  const rawMap = new Map<
    string,
    { id: string; name: string; email?: string | null; role: string; dob: string }
  >();

  monthlyPayload.items.forEach((entry) => {
    const key = (entry.email || entry.id).toLowerCase();
    rawMap.set(key, {
      id: entry.id,
      name: entry.fullName,
      email: entry.email || null,
      role: entry.role || 'Firm Staff',
      dob: entry.dateOfBirth,
    });
  });

  // Also check any cached directory members synchronously for end-of-month rollover (e.g. 29th->1st)
  const cachedDirectory = readCachedUnifiedDirectory();
  if (Array.isArray(cachedDirectory)) {
    cachedDirectory.forEach((member) => {
      if (!member?.dateOfBirth || member.isSuspended) return;
      const status = (member.status || '').toLowerCase();
      if (status === 'terminated' || status === 'inactive') return;
      const key = (member.email || member.employeeId || member.id).toLowerCase();
      if (rawMap.has(key)) return;
      rawMap.set(key, {
        id: member.employeeId || member.id,
        name: member.fullName,
        email: member.email || null,
        role: member.roleTitle || member.jobTitle || 'Firm Staff',
        dob: member.dateOfBirth,
      });
    });
  }

  const upcomingWithin3Days: UpcomingBirthdayRecord[] = [];
  rawMap.forEach((entry) => {
    const proximity = computeBirthdayProximity(entry.dob, BIRTHDAY_ALERT_WINDOW_DAYS);
    if (proximity.isWithinWindow) {
      upcomingWithin3Days.push({
        ...entry,
        proximity,
      });
    }
  });

  upcomingWithin3Days.sort((a, b) => a.proximity.daysUntil - b.proximity.daysUntil);

  if (upcomingWithin3Days.length === 0) return [];

  const todayIso = getEatDateParts().dateKey;
  const userKey = String(currentUser.id || currentUser.email || 'staff').trim().toLowerCase();

  upcomingWithin3Days.forEach((celebrant) => {
    const isSelf = isBirthdayCelebrantUser(currentUser, celebrant);

    // Only alert the birthday person and the HR Manager
    if (!isSelf && !isHrManager) return;

    const audienceTag = isSelf ? 'self' : 'hr';
    const dedupeKey = `mk_birthday_toast_v1_${todayIso}_${userKey}_${audienceTag}_${celebrant.id.toLowerCase()}_${celebrant.proximity.daysUntil}`;
    if (wasBirthdayToastAlreadyShown(dedupeKey)) return;

    const firstName = celebrant.name.split(/\s+/)[0] || celebrant.name;
    const { daysUntil, formattedDate } = celebrant.proximity;

    if (isSelf && daysUntil === 0) {
      const guardUser = {
        id: currentUser.id || celebrant.id,
        email: currentUser.email || celebrant.email,
      };
      if (wasCelebrantPopupShownToday(todayIso, guardUser)) {
        markBirthdayToastShown(dedupeKey);
        return;
      }
      markCelebrantPopupShownToday(todayIso, guardUser);
      markBirthdayToastShown(dedupeKey);
      triggerBirthdayCelebrantPopup(celebrant.name || currentUser.name || firstName);
      return;
    }

    let message = '';
    if (isSelf) {
      if (daysUntil === 1) {
        message = `Early Birthday Wishes, ${firstName}! Your birthday is tomorrow (${formattedDate}).`;
      } else {
        message = `Upcoming Birthday Reminder: Your birthday is in ${daysUntil} days (${formattedDate}), ${firstName}!`;
      }
    } else {
      if (daysUntil === 0) {
        message = `HR Birthday Alert: ${celebrant.name}'s birthday is today (${formattedDate}).`;
      } else if (daysUntil === 1) {
        message = `HR Birthday Alert: ${celebrant.name}'s birthday is tomorrow (${formattedDate}) — 1 day away.`;
      } else {
        message = `HR Birthday Alert: ${celebrant.name}'s birthday is in ${daysUntil} days (${formattedDate}).`;
      }
    }

    markBirthdayToastShown(dedupeKey);
    showCleanMessage(message, 'birthday', { durationMs: 8000 });
  });

  return upcomingWithin3Days;
}
