import type { CaseItem, CourtHearing } from '../types';

export interface StaffCaseIdentity {
  id?: string | null;
  employeeId?: string | null;
  userId?: string | null;
  name?: string | null;
  email?: string | null;
  aliases?: Array<string | null | undefined>;
}

export interface CaseAdvocateEntry {
  name: string;
  id?: string | null;
  ids?: string[];
  email?: string | null;
  isLead?: boolean;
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
  '—',
]);

const HONORIFIC_PREFIX_RE =
  /^(?:adv\.?|advocate|counsel|mr\.?|mrs\.?|ms\.?|miss|dr\.?|prof\.?|hon\.?|esq\.?)\s+/i;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

function normalizeToken(val?: string | null): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function stripHonorifics(val?: string | null): string {
  let cleaned = normalizeToken(val)
    .replace(/\(lead\)/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  while (HONORIFIC_PREFIX_RE.test(cleaned)) {
    cleaned = cleaned.replace(HONORIFIC_PREFIX_RE, '').trim();
  }
  return cleaned;
}

function normalizeNameKey(val?: string | null): string {
  return stripHonorifics(val)
    .replace(/[.,'`’]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeId(val?: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'object') return null;
  const s = String(val).trim().toLowerCase();
  if (!s || PLACEHOLDER_IDS.has(s)) return null;
  return s;
}

function preserveRawId(val?: unknown): string | null {
  if (val === null || val === undefined || typeof val === 'object') return null;
  const raw = String(val).trim();
  const norm = raw.toLowerCase();
  if (!norm || PLACEHOLDER_IDS.has(norm)) return null;
  return raw;
}

function isPlaceholderDisplayName(name: string): boolean {
  const norm = normalizeNameKey(name);
  return !norm || PLACEHOLDER_NAMES.has(norm) || PLACEHOLDER_NAMES.has(normalizeToken(name));
}

function tryParseJsonArrayOrObject(text: string): unknown | null {
  const trimmed = text.trim();
  if (
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  return null;
}

interface RawExtractedEntry {
  name: string;
  ids: string[];
  email: string | null;
}

function extractEntriesFromUnknown(raw: unknown, depth = 0): RawExtractedEntry[] {
  if (raw === null || raw === undefined || depth > 4) return [];

  if (Array.isArray(raw)) {
    return raw.flatMap((item) => extractEntriesFromUnknown(item, depth + 1));
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];

    const parsedJson = tryParseJsonArrayOrObject(trimmed);
    if (parsedJson !== null) {
      return extractEntriesFromUnknown(parsedJson, depth + 1);
    }

    // Split multi-advocate delimited strings cleanly while preserving individual emails/names
    const parts = trimmed
      .split(/[,;\n/&]+/)
      .map((part) => part.trim())
      .filter(Boolean);

    return parts.map((part) => {
      if (EMAIL_RE.test(part)) {
        return { name: '', ids: [], email: part.toLowerCase() };
      }
      return { name: part, ids: [], email: null };
    });
  }

  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const idCandidates = [
      obj.id,
      obj.employee_id,
      obj.employeeId,
      obj.user_id,
      obj.userId,
      obj.staff_id,
      obj.staffId,
      obj.advocate_id,
      obj.advocateId,
      obj.person_id,
      obj.personId,
    ];
    const ids: string[] = [];
    const seenIds = new Set<string>();
    idCandidates.forEach((candidate) => {
      const preserved = preserveRawId(candidate);
      if (preserved) {
        const key = preserved.toLowerCase();
        if (!seenIds.has(key)) {
          seenIds.add(key);
          ids.push(preserved);
        }
      }
    });

    const first = typeof obj.first_name === 'string'
      ? obj.first_name
      : typeof obj.firstName === 'string'
      ? obj.firstName
      : '';
    const last = typeof obj.last_name === 'string'
      ? obj.last_name
      : typeof obj.lastName === 'string'
      ? obj.lastName
      : '';
    const combinedFirstLast = `${first} ${last}`.trim();

    const nameCandidate =
      obj.full_name ??
      obj.fullName ??
      obj.name ??
      obj.display_name ??
      obj.displayName ??
      obj.advocate_name ??
      obj.advocateName ??
      obj.staff_name ??
      obj.staffName ??
      obj.label ??
      combinedFirstLast;

    const rawName = typeof nameCandidate === 'string' ? nameCandidate.trim() : '';

    const emailCandidate =
      obj.email ?? obj.user_email ?? obj.staff_email ?? obj.advocate_email ?? null;
    const rawEmail =
      typeof emailCandidate === 'string' && EMAIL_RE.test(emailCandidate.trim())
        ? emailCandidate.trim().toLowerCase()
        : null;

    // Handle wrapper objects like { advocate: {...} } or { employee: {...} } or { user: {...} }
    if (!rawName && !rawEmail && ids.length === 0) {
      const nested = obj.advocate ?? obj.employee ?? obj.user ?? obj.staff ?? obj.person;
      if (nested) {
        return extractEntriesFromUnknown(nested, depth + 1);
      }
      return [];
    }

    return [{ name: rawName, ids, email: rawEmail }];
  }

  return [];
}

function collectIdsFromUnknown(raw: unknown, out: Map<string, string>, depth = 0): void {
  if (raw === null || raw === undefined || depth > 4) return;

  if (Array.isArray(raw)) {
    raw.forEach((item) => collectIdsFromUnknown(item, out, depth + 1));
    return;
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parsedJson = tryParseJsonArrayOrObject(trimmed);
    if (parsedJson !== null) {
      collectIdsFromUnknown(parsedJson, out, depth + 1);
      return;
    }
    const parts = trimmed.includes(',') || trimmed.includes(';')
      ? trimmed.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean)
      : [trimmed];
    parts.forEach((part) => {
      const preserved = preserveRawId(part);
      if (preserved && !EMAIL_RE.test(preserved)) {
        const key = preserved.toLowerCase();
        if (!out.has(key)) out.set(key, preserved);
      }
    });
    return;
  }

  if (typeof raw === 'object') {
    const entries = extractEntriesFromUnknown(raw, depth + 1);
    entries.forEach((entry) => {
      entry.ids.forEach((id) => {
        const key = id.toLowerCase();
        if (!out.has(key)) out.set(key, id);
      });
    });
    return;
  }

  const preserved = preserveRawId(raw);
  if (preserved) {
    const key = preserved.toLowerCase();
    if (!out.has(key)) out.set(key, preserved);
  }
}

/**
 * Extracts ALL advocates involved in a case across single fields, multi-select arrays,
 * delimited strings, JSON-encoded arrays, nested advocate objects, and PocketBase `expand`
 * relations — preserving lead advocate first and never truncating after 1 or 2 entries.
 */
export function extractCaseAdvocates(
  caseItem: Partial<CaseItem> | Record<string, any> | null | undefined
): CaseAdvocateEntry[] {
  if (!caseItem) return [];
  const raw = caseItem as Record<string, unknown>;
  const expand =
    raw.expand && typeof raw.expand === 'object' ? (raw.expand as Record<string, unknown>) : null;
  const meta: Record<string, unknown> | null = (() => {
    if (!raw.metadata) return null;
    if (typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)) {
      return raw.metadata as Record<string, unknown>;
    }
    if (typeof raw.metadata === 'string') {
      const parsed = tryParseJsonArrayOrObject(raw.metadata);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    }
    return null;
  })();

  // Ordered from primary/lead sources to all multi-advocate, assisting, metadata, and nested/expanded sources
  const orderedSources: unknown[] = [
    raw.leadAdvocate,
    raw.lead_advocate,
    raw.persons_in_conduct,
    raw.personsInConduct,
    raw.person_in_conduct,
    raw.personInConduct,
    raw.lead_advocates,
    raw.leadAdvocates,
    raw.assistingAdvocates,
    raw.assisting_advocates,
    meta?.persons_in_conduct,
    meta?.person_in_conduct,
    meta?.lead_advocate,
    meta?.leadAdvocate,
    meta?.assisting_advocates,
    meta?.assistingAdvocates,
    raw.co_counsel,
    raw.coCounsel,
    raw.other_advocates,
    raw.otherAdvocates,
    raw.advocates,
    raw.assigned_advocates,
    raw.assignedAdvocates,
    raw.assigned_lawyers,
    raw.assignedLawyers,
    raw.assigned_staff,
    raw.assignedStaff,
    raw.counsel,
    raw.lawyers,
    raw.handlers,
    raw.case_team,
    raw.caseTeam,
    raw.team,
    raw.lawyer,
    raw.assigned_lawyer,
    raw.assigned_lawyer_name,
    raw.assigned_to_name,
    raw.handled_by,
    raw.owner_name,
    expand?.person_in_conduct_id,
    expand?.employee_id,
    expand?.lead_advocate_id,
    expand?.person_in_conduct_ids,
    expand?.assisting_advocate_ids,
    expand?.assigned_staff_ids,
    expand?.assigned_advocates,
    expand?.advocates,
    expand?.lawyers,
  ];

  const entries: CaseAdvocateEntry[] = [];
  const indexByNameKey = new Map<string, number>();
  const indexByEmail = new Map<string, number>();
  const indexById = new Map<string, number>();

  const mergeIntoEntry = (idx: number, incoming: RawExtractedEntry) => {
    const target = entries[idx];
    if (!target.name && incoming.name && !isPlaceholderDisplayName(incoming.name)) {
      target.name = incoming.name;
    }
    if (!target.email && incoming.email) {
      target.email = incoming.email;
    }
    if (incoming.ids.length > 0) {
      const mergedIds = new Set(target.ids || []);
      incoming.ids.forEach((id) => mergedIds.add(id));
      target.ids = Array.from(mergedIds);
      if (!target.id) target.id = target.ids[0] || null;
      incoming.ids.forEach((id) => indexById.set(id.toLowerCase(), idx));
    }
    if (target.email) indexByEmail.set(target.email.toLowerCase(), idx);
    const nameKey = normalizeNameKey(target.name);
    if (nameKey) indexByNameKey.set(nameKey, idx);
  };

  orderedSources.forEach((source) => {
    const extracted = extractEntriesFromUnknown(source);
    extracted.forEach((item) => {
      const cleanName = isPlaceholderDisplayName(item.name) ? '' : item.name.trim();
      const nameKey = cleanName ? normalizeNameKey(cleanName) : '';
      const emailKey = item.email ? item.email.toLowerCase() : '';

      if (!nameKey && !emailKey && item.ids.length === 0) {
        return;
      }

      let existingIdx: number | undefined;
      if (nameKey && indexByNameKey.has(nameKey)) {
        existingIdx = indexByNameKey.get(nameKey);
      } else if (emailKey && indexByEmail.has(emailKey)) {
        existingIdx = indexByEmail.get(emailKey);
      } else {
        for (const id of item.ids) {
          const found = indexById.get(id.toLowerCase());
          if (found !== undefined) {
            existingIdx = found;
            break;
          }
        }
      }

      if (existingIdx !== undefined) {
        mergeIntoEntry(existingIdx, { ...item, name: cleanName });
        return;
      }

      const nextIdx = entries.length;
      const newEntry: CaseAdvocateEntry = {
        name: cleanName || item.email || '',
        id: item.ids[0] || null,
        ids: item.ids.length > 0 ? [...item.ids] : undefined,
        email: item.email,
        isLead: nextIdx === 0,
      };
      entries.push(newEntry);

      if (nameKey) indexByNameKey.set(nameKey, nextIdx);
      if (emailKey) indexByEmail.set(emailKey, nextIdx);
      item.ids.forEach((id) => indexById.set(id.toLowerCase(), nextIdx));
    });
  });

  return entries.map((entry, idx) => ({
    ...entry,
    isLead: idx === 0,
  }));
}

/**
 * Returns an ordered, deduplicated list of ALL advocate display names handling a case
 * (lead advocate first, followed by every co-counsel / assisting advocate — never truncated).
 */
export function extractCaseAdvocateNames(
  caseItem: Partial<CaseItem> | Record<string, any> | null | undefined
): string[] {
  return extractCaseAdvocates(caseItem)
    .map((entry) => entry.name.trim())
    .filter((name) => Boolean(name) && !isPlaceholderDisplayName(name));
}

/**
 * Extracts ALL unique staff / employee / user IDs assigned to a case across single fields,
 * multi-select ID arrays, nested advocate objects, and PocketBase `expand` relations.
 */
export function extractCaseAdvocateIds(
  caseItem: Partial<CaseItem> | Record<string, any> | null | undefined
): string[] {
  if (!caseItem) return [];
  const raw = caseItem as Record<string, unknown>;
  const expand =
    raw.expand && typeof raw.expand === 'object' ? (raw.expand as Record<string, unknown>) : null;
  const collected = new Map<string, string>();

  const idSources: unknown[] = [
    raw.person_in_conduct_id,
    raw.employee_id,
    raw.lead_advocate_id,
    raw.assigned_staff_id,
    raw.assigned_to,
    raw.assigned_user_id,
    raw.assigned_lawyer_id,
    raw.user_id,
    raw.owner_id,
    raw.lawyer_id,
    raw.advocate_id,
    raw.handled_by_id,
    raw.person_in_conduct_ids,
    raw.assigned_staff_ids,
    raw.assigned_user_ids,
    raw.assisting_advocate_ids,
    raw.advocate_ids,
    raw.lawyer_ids,
    raw.employee_ids,
    raw.user_ids,
    raw.staff_ids,
    raw.co_counsel_ids,
    // Nested objects / expanded entries can also carry IDs
    raw.persons_in_conduct,
    raw.assistingAdvocates,
    raw.assisting_advocates,
    raw.advocates,
    raw.assigned_advocates,
    raw.assigned_lawyers,
    raw.assigned_staff,
    raw.counsel,
    raw.lawyers,
    raw.case_team,
    raw.team,
    expand?.person_in_conduct_id,
    expand?.employee_id,
    expand?.lead_advocate_id,
    expand?.person_in_conduct_ids,
    expand?.assisting_advocate_ids,
    expand?.assigned_staff_ids,
    expand?.assigned_advocates,
    expand?.advocates,
  ];

  // For string-only name fields (like persons_in_conduct: ["Jane Doe"]), only collect IDs from objects/arrays-of-objects
  const pureIdSourcesCount = 22;
  idSources.forEach((source, idx) => {
    if (idx < pureIdSourcesCount) {
      collectIdsFromUnknown(source, collected);
    } else if (source && typeof source === 'object') {
      // Only extract IDs from nested objects (avoid treating human names as IDs)
      const entries = extractEntriesFromUnknown(source);
      entries.forEach((entry) => {
        entry.ids.forEach((id) => {
          const key = id.toLowerCase();
          if (!collected.has(key)) collected.set(key, id);
        });
      });
    }
  });

  return Array.from(collected.values());
}

function collectIdentityIds(identity: StaffCaseIdentity): Set<string> {
  const ids = new Set<string>();
  [identity.id, identity.employeeId, identity.userId].forEach((raw) => {
    const id = normalizeId(raw);
    if (id) ids.add(id);
  });
  return ids;
}

function tokenizeNormalizedName(cleaned: string): {
  all: string[];
  words: string[];
  initials: string[];
} {
  const all = cleaned
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const words = all.filter((t) => t.length >= 2);
  const initials = all.filter((t) => t.length === 1);
  return { all, words, initials };
}

/**
 * Strict, collision-free person name & email matcher:
 * - Exact email match when an email is present
 * - Exact normalized name match after stripping honorifics (`Adv.`, `Counsel`, `Mr.`, etc.)
 * - Multi-word subset match ONLY when both names have >= 2 full words and ALL full words of
 *   the shorter name appear as exact tokens in the longer name (handles middle names and
 *   reversed name order without EVER letting a single shared first/last name collide)
 * - Unambiguous initial + surname match (e.g., "J. Kato" <-> "John Kato")
 */
export function personNameMatchesStrict(
  candidate: string | null | undefined,
  targetName: string | null | undefined,
  targetEmail?: string | null
): boolean {
  const rawCandidate = normalizeToken(candidate);
  const normTargetEmail = normalizeToken(targetEmail);

  if (normTargetEmail && rawCandidate) {
    if (rawCandidate === normTargetEmail) return true;
    const embeddedEmails = rawCandidate.match(/[^\s<>(),;]+@[^\s<>(),;]+\.[^\s<>(),;]+/g);
    if (embeddedEmails && embeddedEmails.some((e) => e.toLowerCase() === normTargetEmail)) {
      return true;
    }
  }

  const cleanCandidate = normalizeNameKey(candidate);
  const cleanTarget = normalizeNameKey(targetName);

  if (
    !cleanCandidate ||
    !cleanTarget ||
    cleanCandidate.length < 3 ||
    cleanTarget.length < 3 ||
    PLACEHOLDER_NAMES.has(cleanCandidate) ||
    PLACEHOLDER_NAMES.has(cleanTarget)
  ) {
    return false;
  }

  // 1. Exact normalized match
  if (cleanCandidate === cleanTarget) {
    return true;
  }

  const candTokens = tokenizeNormalizedName(cleanCandidate);
  const targTokens = tokenizeNormalizedName(cleanTarget);

  // Never allow a single-token name (e.g. "Grace" or "Kato") to match a multi-token full name
  if (candTokens.all.length < 2 || targTokens.all.length < 2) {
    return false;
  }

  // 2. Multi-word exact token containment (both have >= 2 real words)
  if (candTokens.words.length >= 2 && targTokens.words.length >= 2) {
    const [shorter, longer] =
      candTokens.words.length <= targTokens.words.length
        ? [candTokens.words, targTokens.words]
        : [targTokens.words, candTokens.words];
    const longerSet = new Set(longer);
    if (shorter.every((word) => longerSet.has(word))) {
      return true;
    }
    return false;
  }

  // 3. Initial + full surname match (e.g., "J. Kato" <-> "John Kato" or "J M Kato" <-> "John Mark Kato")
  const [withInitials, fullSide] =
    candTokens.initials.length > 0 && targTokens.words.length >= 2
      ? [candTokens, targTokens]
      : targTokens.initials.length > 0 && candTokens.words.length >= 2
      ? [targTokens, candTokens]
      : [null, null];

  if (withInitials && fullSide && withInitials.words.length >= 1) {
    const fullWords = [...fullSide.words];
    // Every full word on the abbreviated side must exist as an exact word (at least 3 chars) on the full side
    for (const w of withInitials.words) {
      if (w.length < 3) return false;
      const matchIdx = fullWords.indexOf(w);
      if (matchIdx === -1) return false;
      fullWords.splice(matchIdx, 1);
    }
    // Every initial must match the leading letter of a distinct remaining word on the full side
    for (const init of withInitials.initials) {
      const matchIdx = fullWords.findIndex((w) => w.startsWith(init));
      if (matchIdx === -1) return false;
      fullWords.splice(matchIdx, 1);
    }
    return true;
  }

  return false;
}

/**
 * Reliably determines whether a CaseItem involves a given staff member — whether they are
 * the lead person in conduct or one of 2, 3, 4+ co-counsel/assisting advocates — across
 * single fields, multi-select arrays, delimited strings, JSON arrays, nested advocate
 * objects, and PocketBase `expand` relations, matching by user ID, employee ID, email, or
 * strict collision-free normalized name.
 */
export function caseMatchesStaffMember(
  caseItem: CaseItem | Record<string, any> | null | undefined,
  identity: StaffCaseIdentity | null | undefined
): boolean {
  if (!caseItem || !identity) return false;

  // 1. Exact ID match against staff/employee/user IDs
  const staffIds = collectIdentityIds(identity);
  if (staffIds.size > 0) {
    const caseIds = extractCaseAdvocateIds(caseItem);
    for (const cid of caseIds) {
      if (staffIds.has(cid.toLowerCase())) {
        return true;
      }
    }
  }

  // 2. Match against ALL extracted advocate entries (email, nested IDs, or strict name)
  const targetEmail = normalizeToken(identity.email);
  const targetNames = [identity.name, ...(identity.aliases || [])]
    .map((n) => String(n || '').trim())
    .filter(Boolean);

  if (targetNames.length === 0 && !targetEmail) {
    return false;
  }

  const advocates = extractCaseAdvocates(caseItem);
  for (const adv of advocates) {
    if (targetEmail && adv.email && adv.email.toLowerCase() === targetEmail) {
      return true;
    }
    if (staffIds.size > 0 && adv.ids?.some((id) => staffIds.has(id.toLowerCase()))) {
      return true;
    }
    if (!adv.name) continue;

    if (targetNames.length === 0) {
      if (personNameMatchesStrict(adv.name, '', targetEmail)) return true;
    } else {
      for (const name of targetNames) {
        if (personNameMatchesStrict(adv.name, name, targetEmail)) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Reliably determines whether a CourtHearing involves a given staff member via linked
 * case IDs, advocate IDs, email, or strict collision-free name matching across
 * `leadCounsel`, `assignedAdvocates`, and any nested/raw advocate fields.
 */
export function hearingMatchesStaffMember(
  hearing: CourtHearing | Record<string, any> | null | undefined,
  identity: StaffCaseIdentity | null | undefined,
  matchedCaseIds?: Set<string>
): boolean {
  if (!hearing || !identity) return false;
  const raw = hearing as Record<string, unknown>;

  if (matchedCaseIds && typeof raw.caseId === 'string' && matchedCaseIds.has(raw.caseId)) {
    return true;
  }
  if (matchedCaseIds && typeof raw.case_id === 'string' && matchedCaseIds.has(raw.case_id)) {
    return true;
  }

  const staffIds = collectIdentityIds(identity);
  if (staffIds.size > 0) {
    const idMap = new Map<string, string>();
    [
      raw.lead_counsel_id,
      raw.leadCounselId,
      raw.assigned_advocate_ids,
      raw.advocate_ids,
      raw.person_in_conduct_id,
      raw.person_in_conduct_ids,
      raw.employee_id,
    ].forEach((src) => collectIdsFromUnknown(src, idMap));

    for (const key of idMap.keys()) {
      if (staffIds.has(key)) return true;
    }
  }

  const targetEmail = normalizeToken(identity.email);
  const targetNames = [identity.name, ...(identity.aliases || [])]
    .map((n) => String(n || '').trim())
    .filter(Boolean);

  if (targetNames.length === 0 && !targetEmail) {
    return false;
  }

  const entries = [
    ...extractEntriesFromUnknown(raw.leadCounsel),
    ...extractEntriesFromUnknown(raw.lead_counsel),
    ...extractEntriesFromUnknown(raw.assignedAdvocates),
    ...extractEntriesFromUnknown(raw.assigned_advocates),
    ...extractEntriesFromUnknown(raw.persons_in_conduct),
    ...extractEntriesFromUnknown(raw.advocates),
  ];

  for (const entry of entries) {
    if (targetEmail && entry.email && entry.email.toLowerCase() === targetEmail) {
      return true;
    }
    if (staffIds.size > 0 && entry.ids.some((id) => staffIds.has(id.toLowerCase()))) {
      return true;
    }
    if (!entry.name) continue;
    if (targetNames.length === 0) {
      if (personNameMatchesStrict(entry.name, '', targetEmail)) return true;
    } else {
      for (const name of targetNames) {
        if (personNameMatchesStrict(entry.name, name, targetEmail)) return true;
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
    status === 'resolved' ||
    status.includes('closed') ||
    status.includes('concluded') ||
    status.includes('disposed') ||
    status.includes('archived') ||
    status.includes('resolved')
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
