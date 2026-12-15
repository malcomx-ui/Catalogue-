import {
  pb,
  isCollectionKnownMissing,
  isValidPocketBaseId,
  safePbGetPage,
  safePbCreate,
  safePbUpdate,
  safePbDelete,
} from './pocketbase';

function buildAnnouncementAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = String(pb.authStore.token || '').trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export type FirmAnnouncementCategory =
  | 'Practice Directive'
  | 'Court Registry'
  | 'Vault Custody'
  | 'HR & Admin'
  | 'Branch Update'
  | 'General';

export type FirmAnnouncementPriority = 'Normal' | 'Urgent';

export interface FirmAnnouncement {
  id: string;
  title: string;
  body: string;
  category: FirmAnnouncementCategory;
  priority: FirmAnnouncementPriority;
  pinned: boolean;
  issuer: string;
  issuerEmail?: string;
  issuerRole?: string;
  branchScope: string;
  date: string;
  createdAtIso: string;
  /** Seed notices populate the initial dashboard block without triggering unread popups */
  isSeed?: boolean;
}

export interface CreateAnnouncementInput {
  title: string;
  body: string;
  category: FirmAnnouncementCategory;
  priority: FirmAnnouncementPriority;
  pinned: boolean;
  branchScope: string;
  issuer: string;
  issuerEmail?: string;
  issuerRole?: string;
}

export const ANNOUNCEMENT_CATEGORIES: FirmAnnouncementCategory[] = [
  'Practice Directive',
  'Court Registry',
  'Vault Custody',
  'HR & Admin',
  'Branch Update',
  'General',
];

const LOCAL_STORAGE_KEY = 'mk_firm_announcements_v1';
const CHANGE_EVENT = 'mk_firm_announcements_changed';

const LEGACY_SEED_ANNOUNCEMENT_IDS = new Set(['notice-1', 'notice-2', 'notice-3']);

export const SEED_ANNOUNCEMENTS: FirmAnnouncement[] = [];

export function formatAnnouncementTimestamp(iso?: string, fallback?: string): string {
  if (!iso) return fallback || 'Just now';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return fallback || 'Just now';

  const now = new Date();
  const timeStr = parsed.toLocaleTimeString('en-UG', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfTarget) / (1000 * 60 * 60 * 24));

  if (dayDiff === 0) return `Today · ${timeStr}`;
  if (dayDiff === 1) return `Yesterday · ${timeStr}`;
  if (dayDiff > 1 && dayDiff <= 6) return `${dayDiff} days ago`;

  const dateStr = parsed.toLocaleDateString('en-UG', {
    day: '2-digit',
    month: 'short',
    year: parsed.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  });
  return `${dateStr} · ${timeStr}`;
}

export function sortAnnouncements(items: FirmAnnouncement[]): FirmAnnouncement[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aMs = new Date(a.createdAtIso || 0).getTime() || 0;
    const bMs = new Date(b.createdAtIso || 0).getTime() || 0;
    return bMs - aMs;
  });
}

function emitAnnouncementsChanged(items: FirmAnnouncement[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: items }));
  } catch {
    // Ignore custom event errors
  }
}

export function loadLocalAnnouncements(): FirmAnnouncement[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return [];
    }
    const realItems = (parsed as FirmAnnouncement[]).filter(
      (item) => item && !item.isSeed && !LEGACY_SEED_ANNOUNCEMENT_IDS.has(String(item.id))
    );
    return sortAnnouncements(realItems);
  } catch {
    return [];
  }
}

export function saveLocalAnnouncements(items: FirmAnnouncement[]): FirmAnnouncement[] {
  const sorted = sortAnnouncements(items);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(sorted));
    } catch {
      // Ignore storage quota errors
    }
    emitAnnouncementsChanged(sorted);
  }
  return sorted;
}

export function subscribeToAnnouncements(
  callback: (items: FirmAnnouncement[]) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const handleCustom = (event: Event) => {
    const customEvent = event as CustomEvent<FirmAnnouncement[]>;
    if (Array.isArray(customEvent.detail)) {
      callback(sortAnnouncements(customEvent.detail));
    } else {
      callback(loadLocalAnnouncements());
    }
  };

  const handleStorage = (event: StorageEvent) => {
    if (event.key === LOCAL_STORAGE_KEY) {
      callback(loadLocalAnnouncements());
    }
  };

  window.addEventListener(CHANGE_EVENT, handleCustom);
  window.addEventListener('storage', handleStorage);

  return () => {
    window.removeEventListener(CHANGE_EVENT, handleCustom);
    window.removeEventListener('storage', handleStorage);
  };
}

function mapPocketBaseRow(row: Record<string, any>): FirmAnnouncement {
  const createdAtIso = String(row.created_at || row.created || row.createdAtIso || new Date().toISOString());
  const categoryRaw = String(row.category || 'General');
  const category = ANNOUNCEMENT_CATEGORIES.includes(categoryRaw as FirmAnnouncementCategory)
    ? (categoryRaw as FirmAnnouncementCategory)
    : 'General';
  const priority: FirmAnnouncementPriority =
    String(row.priority || 'Normal').toLowerCase() === 'urgent' ? 'Urgent' : 'Normal';

  return {
    id: String(row.id),
    title: String(row.title || 'Firm Announcement'),
    body: String(row.body || row.message || ''),
    category,
    priority,
    pinned: Boolean(row.pinned),
    issuer: String(row.issuer || row.author_name || 'Firm Staff'),
    issuerEmail: row.issuer_email ? String(row.issuer_email) : undefined,
    issuerRole: row.issuer_role ? String(row.issuer_role) : undefined,
    branchScope: String(row.branch_scope || row.branchScope || 'All Branches'),
    createdAtIso,
    date: formatAnnouncementTimestamp(createdAtIso),
    isSeed: false,
  };
}

const ANNOUNCEMENTS_CACHE_TTL_MS = 15000;
let activeAnnouncementsFetchPromise: Promise<FirmAnnouncement[]> | null = null;
let lastAnnouncementsCache: FirmAnnouncement[] | null = null;
let lastAnnouncementsFetchAt = 0;

function invalidateAnnouncementsCache(): void {
  lastAnnouncementsCache = null;
  lastAnnouncementsFetchAt = 0;
}

export async function fetchAnnouncementsFromSupabase(
  forceRefresh: boolean = false
): Promise<FirmAnnouncement[]> {
  if (
    !forceRefresh &&
    lastAnnouncementsCache &&
    Date.now() - lastAnnouncementsFetchAt < ANNOUNCEMENTS_CACHE_TTL_MS
  ) {
    return lastAnnouncementsCache;
  }

  if (!forceRefresh && activeAnnouncementsFetchPromise) {
    return activeAnnouncementsFetchPromise;
  }

  const runFetch = async (): Promise<FirmAnnouncement[]> => {
    const local = loadLocalAnnouncements();
    const byId = new Map<string, FirmAnnouncement>();

    local.forEach((item) => {
      if (!item.isSeed) byId.set(item.id, item);
    });

    if (typeof window !== 'undefined') {
      try {
        const res = await fetch('/api/announcements', {
          headers: buildAnnouncementAuthHeaders(),
        });
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && ct.includes('application/json')) {
          const json = await res.json().catch(() => null);
          if (Array.isArray(json?.data)) {
            json.data.map(mapPocketBaseRow).forEach((item: FirmAnnouncement) => {
              byId.set(item.id, item);
            });
          }
        }
      } catch {
        // Optional backend unavailable in static deployments
      }
    }

    if (!isCollectionKnownMissing('firm_announcements')) {
      try {
        const { items, error, missingCollection } = await safePbGetPage<any>('firm_announcements', 1, 100, {
          sort: '-created',
          skipCache: forceRefresh,
        });
        if (!missingCollection && !error && Array.isArray(items) && items.length > 0) {
          items.map(mapPocketBaseRow).forEach((item) => {
            byId.set(item.id, item);
          });
        }
      } catch {
        // Optional collection unavailable
      }
    }

    const merged = Array.from(byId.values());
    const result = merged.length === 0 ? local : saveLocalAnnouncements(merged);
    lastAnnouncementsCache = result;
    lastAnnouncementsFetchAt = Date.now();
    return result;
  };

  activeAnnouncementsFetchPromise = runFetch().finally(() => {
    activeAnnouncementsFetchPromise = null;
  });

  return activeAnnouncementsFetchPromise;
}

export async function publishAnnouncement(
  input: CreateAnnouncementInput
): Promise<FirmAnnouncement> {
  invalidateAnnouncementsCache();
  const nowIso = new Date().toISOString();
  const id = `ann_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const announcement: FirmAnnouncement = {
    id,
    title: input.title.trim(),
    body: input.body.trim(),
    category: input.category,
    priority: input.priority,
    pinned: input.pinned,
    issuer: input.issuer.trim() || 'Firm Staff',
    issuerEmail: input.issuerEmail,
    issuerRole: input.issuerRole,
    branchScope: input.branchScope || 'All Branches',
    createdAtIso: nowIso,
    date: formatAnnouncementTimestamp(nowIso),
    isSeed: false,
  };

  const current = loadLocalAnnouncements();
  saveLocalAnnouncements([announcement, ...current]);

  if (typeof window !== 'undefined') {
    try {
      await fetch('/api/announcements', {
        method: 'POST',
        headers: buildAnnouncementAuthHeaders(),
        body: JSON.stringify(announcement),
      });
    } catch {
      // Keep local announcement if server route unavailable
    }
  }

  if (!isCollectionKnownMissing('firm_announcements')) {
    try {
      const { data: created } = await safePbCreate<any>('firm_announcements', {
        title: announcement.title,
        body: announcement.body,
        category: announcement.category,
        priority: announcement.priority,
        pinned: announcement.pinned,
        issuer: announcement.issuer,
        issuer_email: announcement.issuerEmail || null,
        issuer_role: announcement.issuerRole || null,
        branch_scope: announcement.branchScope,
        created_at: announcement.createdAtIso,
      });
      if (created?.id) {
        const synced: FirmAnnouncement = { ...announcement, id: String(created.id) };
        const updatedList = loadLocalAnnouncements().map((item) =>
          item.id === announcement.id ? synced : item
        );
        saveLocalAnnouncements(updatedList);
        return synced;
      }
    } catch {
      // Optional collection unavailable; keep local/server announcement
    }
  }

  return announcement;
}

export async function togglePinAnnouncement(id: string): Promise<FirmAnnouncement[]> {
  invalidateAnnouncementsCache();
  const current = loadLocalAnnouncements();
  let nextPinned = false;
  const updated = current.map((item) => {
    if (item.id === id) {
      nextPinned = !item.pinned;
      return { ...item, pinned: nextPinned };
    }
    return item;
  });

  const saved = saveLocalAnnouncements(updated);

  if (typeof window !== 'undefined') {
    try {
      await fetch(`/api/announcements/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: buildAnnouncementAuthHeaders(),
        body: JSON.stringify({ pinned: nextPinned }),
      });
    } catch {
      // ignore if backend unavailable
    }
  }

  if (!isCollectionKnownMissing('firm_announcements') && isValidPocketBaseId(id)) {
    await safePbUpdate('firm_announcements', id, { pinned: nextPinned });
  }

  return saved;
}

export async function deleteAnnouncement(id: string): Promise<FirmAnnouncement[]> {
  invalidateAnnouncementsCache();
  const current = loadLocalAnnouncements();
  const updated = current.filter((item) => item.id !== id);
  const saved = saveLocalAnnouncements(updated);

  if (typeof window !== 'undefined') {
    try {
      await fetch(`/api/announcements/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: buildAnnouncementAuthHeaders(),
      });
    } catch {
      // ignore if backend unavailable
    }
  }

  if (!isCollectionKnownMissing('firm_announcements') && isValidPocketBaseId(id)) {
    await safePbDelete('firm_announcements', id);
  }

  return saved;
}
