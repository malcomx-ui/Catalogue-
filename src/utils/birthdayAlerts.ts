import { isHrManagerUser, type ActiveUser } from '../lib/hrSupabase';
import { pb } from '../lib/pocketbase';
import { readCachedUnifiedDirectory, readLocalHrOverrides } from '../lib/staffDirectory';
import { extractDobFromRecord } from './dob';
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

interface CelebrantPopupGuardContext {
  todayIso: string;
  guardUser: {
    id?: string | null;
    userId?: string | null;
    employeeId?: string | null;
    email?: string | null;
  };
  toastDedupeKey: string;
}

type CelebrantPopupListener = (payload: BirthdayCelebrantPopupPayload) => void;
const celebrantPopupListeners = new Set<CelebrantPopupListener>();
const shownCelebrantPopupKeysMemory = new Set<string>();
const pendingGuardByPopupId = new Map<string, CelebrantPopupGuardContext>();
let pendingCelebrantPopup: {
  payload: BirthdayCelebrantPopupPayload;
  guardContext?: CelebrantPopupGuardContext;
} | null = null;
let hasForcedMonthlyRefreshThisSession = false;

export function clearPendingBirthdayCelebrantPopup(): void {
  pendingCelebrantPopup = null;
  pendingGuardByPopupId.clear();
  hasForcedMonthlyRefreshThisSession = false;
}

export function markBirthdayCelebrantPopupDisplayed(popupId?: string | null): void {
  if (!popupId) return;
  const guardContext = pendingGuardByPopupId.get(popupId);
  if (!guardContext) return;
  pendingGuardByPopupId.delete(popupId);
  markCelebrantPopupShownToday(guardContext.todayIso, guardContext.guardUser);
  if (guardContext.toastDedupeKey) {
    markBirthdayToastShown(guardContext.toastDedupeKey);
  }
}

export function subscribeToBirthdayCelebrantPopup(
  listener: CelebrantPopupListener
): () => void {
  celebrantPopupListeners.add(listener);

  if (pendingCelebrantPopup) {
    const pending = pendingCelebrantPopup;
    pendingCelebrantPopup = null;
    const alreadyShown =
      pending.guardContext &&
      wasCelebrantPopupShownToday(pending.guardContext.todayIso, pending.guardContext.guardUser);
    if (alreadyShown) {
      pendingGuardByPopupId.delete(pending.payload.id);
    } else {
      if (pending.guardContext) {
        pendingGuardByPopupId.set(pending.payload.id, pending.guardContext);
      }
      try {
        listener(pending.payload);
      } catch {
        pendingGuardByPopupId.delete(pending.payload.id);
      }
    }
  }

  return () => {
    celebrantPopupListeners.delete(listener);
  };
}

export function triggerBirthdayCelebrantPopup(
  name: string,
  guardContext?: CelebrantPopupGuardContext
): void {
  if (
    guardContext &&
    wasCelebrantPopupShownToday(guardContext.todayIso, guardContext.guardUser)
  ) {
    return;
  }

  if (guardContext) {
    const targetKeys = getCelebrantPopupDailyKeys(guardContext.todayIso, guardContext.guardUser);
    const alreadyQueued = Array.from(pendingGuardByPopupId.values()).some((ctx) => {
      if (ctx.todayIso !== guardContext.todayIso) return false;
      const ctxKeys = getCelebrantPopupDailyKeys(ctx.todayIso, ctx.guardUser);
      return ctxKeys.some((k) => targetKeys.includes(k));
    });
    if (alreadyQueued) return;
  }

  const cleanName = String(name || '').trim() || 'Friend';
  const payload: BirthdayCelebrantPopupPayload = {
    id: `bday-popup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
  };

  if (celebrantPopupListeners.size === 0) {
    pendingCelebrantPopup = { payload, guardContext };
    if (guardContext) {
      pendingGuardByPopupId.set(payload.id, guardContext);
    }
    return;
  }

  if (guardContext) {
    pendingGuardByPopupId.set(payload.id, guardContext);
  }
  let deliveredCount = 0;
  celebrantPopupListeners.forEach((listener) => {
    try {
      listener(payload);
      deliveredCount += 1;
    } catch {
      // Ignore listener errors
    }
  });
  if (deliveredCount === 0) {
    pendingGuardByPopupId.delete(payload.id);
    pendingCelebrantPopup = { payload, guardContext };
    if (guardContext) {
      pendingGuardByPopupId.set(payload.id, guardContext);
    }
  }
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
  userId?: string | null;
  employeeId?: string | null;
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
  user:
    | (ActiveUser & {
        userId?: string | null;
        user_id?: string | null;
        employeeId?: string | null;
        employee_id?: string | null;
      })
    | null
    | undefined,
  celebrant: {
    id?: string | null;
    userId?: string | null;
    employeeId?: string | null;
    email?: string | null;
    name?: string | null;
  }
): boolean {
  if (!user) return false;

  const userIds = new Set(
    [user.id, user.userId, (user as any).user_id, user.employeeId, (user as any).employee_id]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const celebIds = [celebrant.id, celebrant.userId, celebrant.employeeId]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);
  if (celebIds.some((cid) => userIds.has(cid))) return true;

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
  user: {
    id?: string | null;
    userId?: string | null;
    employeeId?: string | null;
    email?: string | null;
  }
): string[] {
  const keys = new Set<string>();
  const cleanEmail = String(user.email || '').trim().toLowerCase();
  if (cleanEmail) keys.add(`mk_birthday_celebrant_popup_v1_${todayIso}_email:${cleanEmail}`);
  [user.id, user.userId, user.employeeId].forEach((candidate) => {
    const cleanId = String(candidate || '').trim().toLowerCase();
    if (cleanId) keys.add(`mk_birthday_celebrant_popup_v1_${todayIso}_id:${cleanId}`);
  });
  if (keys.size === 0) keys.add(`mk_birthday_celebrant_popup_v1_${todayIso}_staff`);
  return Array.from(keys);
}

function wasCelebrantPopupShownToday(
  todayIso: string,
  user: {
    id?: string | null;
    userId?: string | null;
    employeeId?: string | null;
    email?: string | null;
  }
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
  user: {
    id?: string | null;
    userId?: string | null;
    employeeId?: string | null;
    email?: string | null;
  }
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
  currentUser?: (ActiveUser & {
    userId?: string | null;
    user_id?: string | null;
    employeeId?: string | null;
    employee_id?: string | null;
    roleTitle?: string | null;
    jobTitle?: string | null;
    department?: string | null;
  }) | null;
  availableUsers?: Array<any>;
}): Promise<UpcomingBirthdayRecord[]> {
  const { currentUser, availableUsers = [] } = params;
  if (!currentUser) return [];

  const isHrManager = isHrManagerUser(currentUser);
  const monthlyPayload = await getOrLoadMonthlyStaffBirthdays({
    fallbackUsers: availableUsers,
  });

  type RawBirthdayEntry = {
    id: string;
    userId?: string | null;
    employeeId?: string | null;
    name: string;
    email?: string | null;
    role: string;
    dob: string;
  };

  const rawMap = new Map<string, RawBirthdayEntry>();

  const findExistingMapKey = (candidate: {
    id?: string | null;
    userId?: string | null;
    employeeId?: string | null;
    email?: string | null;
  }): string | null => {
    const emailLower = String(candidate.email || '').trim().toLowerCase();
    if (emailLower && rawMap.has(`email:${emailLower}`)) return `email:${emailLower}`;
    const candidateIds = [candidate.employeeId, candidate.userId, candidate.id]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean);
    for (const [k, existing] of rawMap.entries()) {
      if (emailLower && existing.email && existing.email.toLowerCase() === emailLower) return k;
      const existingIds = [existing.id, existing.userId, existing.employeeId]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean);
      if (candidateIds.some((cid) => existingIds.includes(cid))) return k;
    }
    return null;
  };

  const upsertCandidate = (candidate: RawBirthdayEntry, preferNewDob: boolean) => {
    if (!candidate.dob) return;
    const matchedKey = findExistingMapKey(candidate);
    if (matchedKey) {
      const existing = rawMap.get(matchedKey)!;
      rawMap.set(matchedKey, {
        id: existing.id || candidate.id,
        userId: existing.userId || candidate.userId || null,
        employeeId: existing.employeeId || candidate.employeeId || null,
        name: existing.name || candidate.name,
        email: existing.email || candidate.email || null,
        role: existing.role || candidate.role || 'Firm Staff',
        dob: preferNewDob ? candidate.dob : existing.dob || candidate.dob,
      });
      return;
    }
    const emailLower = String(candidate.email || '').trim().toLowerCase();
    const mapKey = emailLower
      ? `email:${emailLower}`
      : `id:${String(candidate.employeeId || candidate.userId || candidate.id).toLowerCase()}`;
    rawMap.set(mapKey, candidate);
  };

  const mergeMonthlyItems = (items: typeof monthlyPayload.items, preferNewDob: boolean) => {
    items.forEach((entry) => {
      upsertCandidate(
        {
          id: entry.id,
          userId: entry.userId || null,
          employeeId: entry.employeeId || null,
          name: entry.fullName,
          email: entry.email || null,
          role: entry.role || 'Firm Staff',
          dob: entry.dateOfBirth,
        },
        preferNewDob
      );
    });
  };

  mergeMonthlyItems(monthlyPayload.items, false);

  // Merge any cached directory members synchronously (also catches DOB updates and end-of-month rollovers)
  const cachedDirectory = readCachedUnifiedDirectory();
  if (Array.isArray(cachedDirectory)) {
    cachedDirectory.forEach((member) => {
      if (!member?.dateOfBirth || member.isSuspended) return;
      const status = (member.status || '').toLowerCase();
      if (status === 'terminated' || status === 'inactive') return;
      upsertCandidate(
        {
          id: member.employeeId || member.id || member.userId || '',
          userId: member.userId || null,
          employeeId: member.employeeId || null,
          name: member.fullName,
          email: member.email || null,
          role: member.roleTitle || member.jobTitle || 'Firm Staff',
          dob: member.dateOfBirth,
        },
        true
      );
    });
  }

  // Merge availableUsers directly in case monthly cache predated newly hydrated user DOBs
  if (Array.isArray(availableUsers)) {
    availableUsers.forEach((u) => {
      if (!u || u.isSuspended) return;
      const status = String(u.status || '').toLowerCase();
      if (status === 'terminated' || status === 'inactive' || u.isActive === false) return;
      const resolvedDob = extractDobFromRecord(u);
      if (!resolvedDob) return;
      const primaryId = String(u.employeeId || u.employee_id || u.id || u.userId || u.user_id || '').trim();
      if (!primaryId && !u.email) return;
      upsertCandidate(
        {
          id: primaryId || String(u.email),
          userId: String(u.userId || u.user_id || u.id || '').trim() || null,
          employeeId: String(u.employeeId || u.employee_id || '').trim() || null,
          name: String(u.name || u.full_name || u.email || 'Staff').trim(),
          email: u.email || null,
          role: String(u.roleTitle || u.jobTitle || u.role || 'Firm Staff'),
          dob: resolvedDob,
        },
        true
      );
    });
  }

  // Direct self DOB check across currentUser, PocketBase auth record, and local HR overrides
  const pbAuthRec = (pb?.authStore?.record as Record<string, any> | null) || null;
  const selfOverrides = readLocalHrOverrides();
  const selfOverrideKeys = [
    currentUser.email,
    currentUser.id,
    (currentUser as any).userId,
    (currentUser as any).employeeId,
    (currentUser as any).employee_id,
  ]
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean);
  const matchingSelfOverride = selfOverrideKeys.map((k) => selfOverrides[k]).find(Boolean) || null;
  const selfAuthMatch =
    pbAuthRec &&
    isBirthdayCelebrantUser(currentUser, {
      id: pbAuthRec.id,
      userId: pbAuthRec.id,
      employeeId: pbAuthRec.employee_id,
      email: pbAuthRec.email,
      name: pbAuthRec.name || pbAuthRec.full_name,
    })
      ? pbAuthRec
      : null;

  const directSelfDob = extractDobFromRecord(
    matchingSelfOverride,
    currentUser as Record<string, any>,
    selfAuthMatch
  );
  if (directSelfDob) {
    const selfId = String(
      (currentUser as any).employeeId ||
        (currentUser as any).employee_id ||
        currentUser.id ||
        currentUser.email ||
        'self'
    ).trim();
    upsertCandidate(
      {
        id: selfId,
        userId: String((currentUser as any).userId || (currentUser as any).user_id || currentUser.id || '').trim() || null,
        employeeId: String((currentUser as any).employeeId || (currentUser as any).employee_id || '').trim() || null,
        name: String(currentUser.name || currentUser.email || 'Friend').trim(),
        email: currentUser.email || null,
        role: String(currentUser.roleTitle || currentUser.jobTitle || currentUser.role || 'Firm Staff'),
        dob: directSelfDob,
      },
      true
    );
  }

  // If cached monthly payload was empty or lacked the signed-in user, force one network refresh per session
  const hasSelfCandidate = Array.from(rawMap.values()).some((entry) =>
    isBirthdayCelebrantUser(currentUser, entry)
  );
  if (
    !hasForcedMonthlyRefreshThisSession &&
    (monthlyPayload.items.length === 0 || !hasSelfCandidate)
  ) {
    hasForcedMonthlyRefreshThisSession = true;
    try {
      const refreshedMonthly = await getOrLoadMonthlyStaffBirthdays({
        forceRefresh: true,
        fallbackUsers: availableUsers,
      });
      if (Array.isArray(refreshedMonthly.items) && refreshedMonthly.items.length > 0) {
        mergeMonthlyItems(refreshedMonthly.items, true);
      }
    } catch {
      // Keep local/cached entries
    }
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

    const firstName = celebrant.name.split(/\s+/)[0] || celebrant.name;
    const { daysUntil, formattedDate } = celebrant.proximity;

    if (isSelf && daysUntil === 0) {
      const guardUser = {
        id: currentUser.id || celebrant.id,
        userId: (currentUser as any).userId || (currentUser as any).user_id || celebrant.userId,
        employeeId:
          (currentUser as any).employeeId ||
          (currentUser as any).employee_id ||
          celebrant.employeeId,
        email: currentUser.email || celebrant.email,
      };
      if (wasCelebrantPopupShownToday(todayIso, guardUser)) {
        markBirthdayToastShown(dedupeKey);
        return;
      }
      triggerBirthdayCelebrantPopup(celebrant.name || currentUser.name || firstName, {
        todayIso,
        guardUser,
        toastDedupeKey: dedupeKey,
      });
      return;
    }

    if (wasBirthdayToastAlreadyShown(dedupeKey)) return;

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
