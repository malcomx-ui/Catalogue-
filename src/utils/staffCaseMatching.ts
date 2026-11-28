import type { CaseItem } from '../types';

export interface StaffCaseIdentity {
  id?: string | null;
  employeeId?: string | null;
  userId?: string | null;
  name?: string | null;
  email?: string | null;
  aliases?: Array<string | null | undefined>;
}

const PLACEHOLDER_IDS = new Set([
  'me',
  'current-staff',
  'unknown',
  'none',
  'null',
  'undefined',
  'n/a',
]);

const PLACEHOLDER_NAMES = new Set([
  'unassigned',
  'n/a',
  'na',
  'none',
  'tbd',
  'unknown',
  'firm staff',
  'staff member',
  'mk advocates',
  'pending',
  '-',
]);

const HONORIFIC_PREFIX_RE =
  /^(?:adv\.?|advocate|counsel|mr\.?|mrs\.?|ms\.?|miss|dr\.?|prof\.?|hon\.?|esq\.?)\s+/i;

function normalizeToken(val?: string | null): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function stripHonorifics(val?: string | null): string {
  let cleaned = normalizeToken(val);
  while (HONORIFIC_PREFIX_RE.test(cleaned)) {
    cleaned = cleaned.replace(HONORIFIC_PREFIX_RE, '').trim();
  }
  return cleaned;
}

function normalizeId(val?: unknown): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim().toLowerCase();
  if (!s || PLACEHOLDER_IDS.has(s)) return null;
  return s;
}

function collectIdentityIds(identity: StaffCaseIdentity): Set<string> {
  const ids = new Set<string>();
  [identity.id, identity.employeeId, identity.userId].forEach((raw) => {
    const id = normalizeId(raw);
    if (id) ids.add(id);
  });
  return ids;
}

function collectCaseAssignedIds(caseItem: CaseItem): Set<string> {
  const ids = new Set<string>();
  const raw = caseItem as unknown as Record<string, unknown>;

  const singleFields = [
    caseItem.person_in_conduct_id,
    caseItem.employee_id,
    caseItem.lead_advocate_id,
    raw.assigned_staff_id,
    raw.assigned_to,
    raw.assigned_user_id,
    raw.assigned_lawyer_id,
    raw.user_id,
    raw.owner_id,
    raw.lawyer_id,
    raw.advocate_id,
    raw.handled_by_id,
  ];

  singleFields.forEach((val) => {
    if (Array.isArray(val)) {
      val.forEach((entry) => {
        const id = normalizeId(entry);
        if (id) ids.add(id);
      });
    } else {
      const id = normalizeId(val);
      if (id) ids.add(id);
    }
  });

  const arrayFields = [
    caseItem.person_in_conduct_ids,
    raw.assigned_staff_ids,
    raw.assigned_user_ids,
    raw.assisting_advocate_ids,
  ];

  arrayFields.forEach((arr) => {
    if (Array.isArray(arr)) {
      arr.forEach((entry) => {
        const id = normalizeId(entry);
        if (id) ids.add(id);
      });
    }
  });

  return ids;
}

function splitCandidateNames(raw?: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.flatMap((entry) => splitCandidateNames(entry));
  }
  const text = String(raw).trim();
  if (!text) return [];
  const parts = text
    .split(/[,;\n/&]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  // Keep both split pieces and full string if it had separators
  return parts.length > 1 ? [text, ...parts] : parts;
}

function collectCaseAssignedNames(caseItem: CaseItem): string[] {
  const raw = caseItem as unknown as Record<string, unknown>;
  const candidates = [
    ...splitCandidateNames(caseItem.leadAdvocate),
    ...splitCandidateNames(caseItem.assistingAdvocates),
    ...splitCandidateNames(caseItem.person_in_conduct),
    ...splitCandidateNames(caseItem.persons_in_conduct),
    ...splitCandidateNames(raw.lawyer),
    ...splitCandidateNames(raw.assigned_lawyer),
    ...splitCandidateNames(raw.assigned_lawyer_name),
    ...splitCandidateNames(raw.assigned_to_name),
    ...splitCandidateNames(raw.handled_by),
    ...splitCandidateNames(raw.owner_name),
  ];

  const seen = new Set<string>();
  const unique: string[] = [];
  candidates.forEach((c) => {
    const key = normalizeToken(c);
    if (key && !PLACEHOLDER_NAMES.has(key) && !seen.has(key)) {
      seen.add(key);
      unique.push(c);
    }
  });
  return unique;
}

function candidateMatchesNameOrEmail(
  candidate: string,
  targetName: string,
  targetEmail: string
): boolean {
  const rawCandidate = normalizeToken(candidate);
  const cleanCandidate = stripHonorifics(candidate);
  if (!cleanCandidate || cleanCandidate.length < 3 || PLACEHOLDER_NAMES.has(cleanCandidate)) {
    return false;
  }

  if (targetEmail && (rawCandidate === targetEmail || rawCandidate.includes(targetEmail))) {
    return true;
  }

  const cleanTarget = stripHonorifics(targetName);
  if (!cleanTarget || cleanTarget.length < 3 || PLACEHOLDER_NAMES.has(cleanTarget)) {
    return false;
  }

  if (cleanCandidate === cleanTarget) {
    return true;
  }

  // Substring check only when the shorter string is a meaningful full token (at least 4 chars)
  if (cleanTarget.length >= 4 && cleanCandidate.includes(cleanTarget)) {
    return true;
  }
  if (cleanCandidate.length >= 4 && cleanTarget.includes(cleanCandidate)) {
    // Ensure it matches on word boundary so "ann" doesn't match "hannah"
    const boundaryRe = new RegExp(`(?:^|\\s)${cleanCandidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|\\s)`);
    if (boundaryRe.test(cleanTarget)) {
      return true;
    }
  }

  // Multi-part name token overlap (handles middle names, reversed order, initials)
  const targetTokens = cleanTarget.split(' ').filter((t) => t.length >= 3);
  const candidateTokens = cleanCandidate.split(' ').filter((t) => t.length >= 3);
  if (targetTokens.length >= 2 && candidateTokens.length >= 2) {
    const matched = targetTokens.filter((tok) => candidateTokens.includes(tok));
    if (matched.length >= 2) {
      return true;
    }
  }

  return false;
}

/**
 * Reliably determines whether a CaseItem is handled by / assigned to a given staff member
 * across ID fields (`person_in_conduct_id`, `person_in_conduct_ids`, `employee_id`,
 * `lead_advocate_id`, raw owner/assignee IDs) and name/email fields (`leadAdvocate`,
 * `assistingAdvocates`, `person_in_conduct`, `persons_in_conduct`, etc.).
 */
export function caseMatchesStaffMember(
  caseItem: CaseItem,
  identity: StaffCaseIdentity | null | undefined
): boolean {
  if (!caseItem || !identity) return false;

  // 1. Exact ID match against staff/employee/user IDs
  const staffIds = collectIdentityIds(identity);
  if (staffIds.size > 0) {
    const caseIds = collectCaseAssignedIds(caseItem);
    for (const sid of staffIds) {
      if (caseIds.has(sid)) {
        return true;
      }
    }
  }

  // 2. Reliable name / email / alias match across all counsel & conduct fields
  const targetEmail = normalizeToken(identity.email);
  const targetNames = [identity.name, ...(identity.aliases || [])]
    .map((n) => String(n || '').trim())
    .filter(Boolean);

  if (targetNames.length === 0 && !targetEmail) {
    return false;
  }

  const candidates = collectCaseAssignedNames(caseItem);
  for (const candidate of candidates) {
    if (targetNames.length === 0) {
      if (candidateMatchesNameOrEmail(candidate, '', targetEmail)) return true;
    } else {
      for (const name of targetNames) {
        if (candidateMatchesNameOrEmail(candidate, name, targetEmail)) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Classifies whether a case is concluded/closed vs active, aligned with CaseList & PocketBase closure fields.
 */
export function isCaseConcludedOrClosed(caseItem: CaseItem): boolean {
  const stage = normalizeToken(caseItem.stage);
  const status = normalizeToken(caseItem.status);
  const closureYear = normalizeToken(
    caseItem.year_of_closure !== undefined && caseItem.year_of_closure !== null
      ? String(caseItem.year_of_closure)
      : ''
  );
  const hasValidClosureYear = Boolean(
    closureYear && closureYear !== '0' && closureYear !== 'null' && closureYear !== 'undefined'
  );

  if (hasValidClosureYear) return true;

  if (
    stage.includes('disposed') ||
    stage.includes('closed') ||
    stage.includes('concluded')
  ) {
    return true;
  }

  return (
    status === 'closed' ||
    status === 'archived' ||
    status === 'disposed' ||
    status === 'concluded' ||
    status === 'completed' ||
    status === 'settled' ||
    status === 'withdrawn' ||
    status === 'dismissed' ||
    status.includes('closed') ||
    status.includes('concluded') ||
    status.includes('disposed') ||
    status.includes('archived')
  );
}

function parseSortableDateMs(raw?: string | null): number | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Orders a staff member's cases with active matters first (soonest hearing / most recently updated first),
 * followed by concluded matters ordered by most recent update.
 */
export function sortCasesForStaffWorkspace(items: CaseItem[]): CaseItem[] {
  return [...items].sort((a, b) => {
    const aClosed = isCaseConcludedOrClosed(a);
    const bClosed = isCaseConcludedOrClosed(b);
    if (aClosed !== bClosed) return aClosed ? 1 : -1;

    if (!aClosed && !bClosed) {
      const aNext = parseSortableDateMs(a.nextHearingDate || a.hearing_date);
      const bNext = parseSortableDateMs(b.nextHearingDate || b.hearing_date);
      if (aNext !== null && bNext !== null && aNext !== bNext) {
        return aNext - bNext;
      }
      if (aNext !== null && bNext === null) return -1;
      if (aNext === null && bNext !== null) return 1;
    }

    const aUpdated = parseSortableDateMs(a.lastUpdated || a.filingDate) ?? 0;
    const bUpdated = parseSortableDateMs(b.lastUpdated || b.filingDate) ?? 0;
    if (aUpdated !== bUpdated) return bUpdated - aUpdated;

    return (a.title || '').localeCompare(b.title || '');
  });
}
