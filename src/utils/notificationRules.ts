import type { CaseItem, CourtHearing, NotificationRulesConfig } from '../types';
import {
  isRequisitionNotificationForUser,
  type ApproverDirectoryCandidate,
  type RequisitionNotification,
} from '../lib/cashRequisitionStore';
import {
  formatAnnouncementTimestamp,
  type FirmAnnouncement,
} from '../lib/announcementsStore';
import { DEFAULT_NOTIFICATION_RULES } from '../data/defaultSettings';
import {
  isLeaveNotificationForUser,
  isLeaveNotificationReadByUser,
  type LeaveActorIdentity,
  type LeaveNotificationItem,
} from '../lib/leaveWorkflow';

export type UnifiedNotificationCategory = 'announcement' | 'requisition' | 'hearing' | 'approval' | 'leave';

export interface UnifiedNotificationItem {
  id: string;
  category: UnifiedNotificationCategory;
  /** Lower number = higher priority (1 = urgent/today/new announcement, 2 = decision/approval, 3 = upcoming deadline) */
  priority: 1 | 2 | 3;
  unread: boolean;
  code: string;
  badgeLabel: string;
  badgeTone: 'danger' | 'success' | 'warning' | 'gold' | 'navy';
  title: string;
  subtitle: string;
  body: string;
  timestampLabel: string;
  targetTab: 'announcements' | 'cash_requisitions' | 'causelist' | 'approvals' | 'my_workspace' | 'hr';
  /** Optional HR Management sub-tab target when targetTab === 'hr' */
  targetHrSubTab?: 'employees' | 'leaves' | 'policies' | 'birthdays' | 'erequisition';
  /** Original RequisitionNotification id when category === 'requisition' */
  requisitionNotificationId?: string;
  /** Requisition id when category === 'requisition' */
  requisitionId?: string;
  /** Leave request id when category === 'leave' */
  leaveRequestId?: string;
  /** Original LeaveNotificationItem id when category === 'leave' */
  leaveNotificationId?: string;
  /** Leave notification type when category === 'leave' */
  leaveNotificationType?: LeaveNotificationItem['type'];
  /** Days until hearing/deadline (0 = today, >0 = future) when category === 'hearing' */
  daysUntil?: number;
  /** Epoch ms for recency sorting on newly posted announcements */
  createdAtMs?: number;
}

export interface EvaluateNotificationRulesParams {
  rules?: Partial<NotificationRulesConfig> | null;
  canAccessRestrictedWorkflow: boolean;
  canAccessApprovals?: boolean;
  canAccessCashRequisitions?: boolean;
  canApproveCashRequisitions?: boolean;
  canAccessHr?: boolean;
  isSuperAdmin: boolean;
  selectedBranchFilter: string;
  userBranchId?: string | null;
  userBranchName?: string | null;
  decisionNotifications: RequisitionNotification[];
  hearings: CourtHearing[];
  cases: CaseItem[];
  approvalsBadgeCount: number;
  readAlertIds: string[];
  announcements?: FirmAnnouncement[];
  leaveNotifications?: LeaveNotificationItem[];
  currentUserIdentity?: LeaveActorIdentity | null;
  directoryUsers?: ApproverDirectoryCandidate[];
}

export function resolveNotificationRules(
  rules?: Partial<NotificationRulesConfig> | null
): NotificationRulesConfig {
  const leadDays = Number(rules?.hearingLeadDays);
  return {
    ...DEFAULT_NOTIFICATION_RULES,
    ...(rules || {}),
    hearingLeadDays:
      Number.isFinite(leadDays) && leadDays >= 1 && leadDays <= 60
        ? Math.round(leadDays)
        : DEFAULT_NOTIFICATION_RULES.hearingLeadDays,
  };
}

function getLocalTodayIso(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function parseIsoDateOnly(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  const isoMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const yyyy = parsed.getFullYear();
  const mm = String(parsed.getMonth() + 1).padStart(2, '0');
  const dd = String(parsed.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function diffDaysFromToday(isoDate: string, todayIso: string): number {
  const target = new Date(`${isoDate}T00:00:00`);
  const today = new Date(`${todayIso}T00:00:00`);
  return Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

function normalizeBranchToken(val?: string | null): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\s+branch$/i, '')
    .replace(/\s*\(head office\)$/i, '')
    .trim();
}

function matchesBranchScope(
  itemBranchId: string | undefined,
  itemBranchName: string | undefined,
  activeBranchFilter: string,
  userBranchId: string | null | undefined,
  userBranchName: string | null | undefined,
  isSuperAdmin: boolean,
  branchScopedAlerts: boolean
): boolean {
  if (!branchScopedAlerts) return true;

  const filterActive = activeBranchFilter && activeBranchFilter !== 'all';
  if (filterActive) {
    const filterNorm = normalizeBranchToken(activeBranchFilter);
    if (itemBranchId && itemBranchId === activeBranchFilter) return true;
    if (itemBranchId && normalizeBranchToken(itemBranchId) === filterNorm) return true;
    if (itemBranchName && normalizeBranchToken(itemBranchName).includes(filterNorm)) return true;
    return !itemBranchId && !itemBranchName;
  }

  // When filter is 'all', Super Admins see firm-wide alerts; regular staff see their assigned branch
  if (isSuperAdmin) return true;
  if (!userBranchId && !userBranchName) return true;

  const userIdNorm = normalizeBranchToken(userBranchId);
  const userNameNorm = normalizeBranchToken(userBranchName);
  const itemIdNorm = normalizeBranchToken(itemBranchId);
  const itemNameNorm = normalizeBranchToken(itemBranchName);

  if (!itemIdNorm && !itemNameNorm) return true;
  if (userIdNorm && itemIdNorm && userIdNorm === itemIdNorm) return true;
  if (userNameNorm && itemNameNorm && (itemNameNorm.includes(userNameNorm) || userNameNorm.includes(itemNameNorm))) {
    return true;
  }
  return false;
}

const GENERIC_ASSIGNEE_PLACEHOLDERS = new Set([
  'unassigned',
  'tbd',
  'n/a',
  'na',
  'none',
  'staff',
  'staff member',
  'all',
  'firm',
  'general',
  'pending',
]);

interface TargetedUserIdentity {
  ids: Set<string>;
  emails: Set<string>;
  names: string[];
}

function normalizeAssigneeName(value?: string | null): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function buildTargetedUserIdentity(
  user?: LeaveActorIdentity | null,
  directoryUsers?: ApproverDirectoryCandidate[]
): TargetedUserIdentity | null {
  if (!user) return null;
  const ids = new Set<string>();
  const emails = new Set<string>();
  const namesSet = new Set<string>();

  const addId = (val?: string | null) => {
    const clean = String(val || '').trim().toLowerCase();
    if (clean) ids.add(clean);
  };
  const addEmail = (val?: string | null) => {
    const clean = String(val || '').trim().toLowerCase();
    if (clean && clean.includes('@')) emails.add(clean);
  };
  const addName = (val?: string | null) => {
    const clean = normalizeAssigneeName(val);
    if (clean && !GENERIC_ASSIGNEE_PLACEHOLDERS.has(clean)) namesSet.add(clean);
  };

  addId(user.id);
  addId(user.userId);
  addId(user.employeeId);
  addEmail(user.email);
  addName(user.name);

  if (Array.isArray(directoryUsers) && directoryUsers.length > 0) {
    directoryUsers.forEach((rec) => {
      const recRaw = rec as Record<string, unknown>;
      const recIds = [rec.id, recRaw.employee_id, recRaw.employeeId]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean);
      const recEmail = String(rec.email || '').trim().toLowerCase();
      const recNames = [rec.name, rec.full_name, recRaw.fullName]
        .map((v) => normalizeAssigneeName(typeof v === 'string' ? v : undefined))
        .filter(Boolean);

      const matchesRec =
        recIds.some((id) => ids.has(id)) ||
        (Boolean(recEmail) && emails.has(recEmail)) ||
        recNames.some((n) => namesSet.has(n));

      if (matchesRec) {
        recIds.forEach((id) => ids.add(id));
        addEmail(recEmail);
        recNames.forEach((n) => addName(n));
      }
    });
  }

  if (ids.size === 0 && emails.size === 0 && namesSet.size === 0) {
    return null;
  }

  return { ids, emails, names: Array.from(namesSet) };
}

function matchesPersonName(userNames: string[], candidateName: string): boolean {
  const normCandidate = normalizeAssigneeName(candidateName);
  if (!normCandidate || GENERIC_ASSIGNEE_PLACEHOLDERS.has(normCandidate)) return false;

  for (const userName of userNames) {
    if (userName === normCandidate) return true;
    const userTokens = userName.split(' ').filter((t) => t.length >= 2);
    const candTokens = normCandidate.split(' ').filter((t) => t.length >= 2);
    if (userTokens.length >= 2 && candTokens.length >= 2) {
      const [shorter, longer] =
        userTokens.length <= candTokens.length ? [userTokens, candTokens] : [candTokens, userTokens];
      const longerSet = new Set(longer);
      if (shorter.every((t) => longerSet.has(t))) {
        return true;
      }
    }
  }
  return false;
}

function matchesTargetedCaseOrHearingRecipient(
  hearing: CourtHearing | undefined,
  linkedCase: CaseItem | undefined,
  userIdentity: TargetedUserIdentity | null,
  activeBranchFilter: string,
  userBranchId: string | null | undefined,
  userBranchName: string | null | undefined,
  isSuperAdmin: boolean
): boolean {
  if (!userIdentity) return false;

  const assignedIds: string[] = [];
  const assignedEmails: string[] = [];
  const assignedNames: string[] = [];

  const collectId = (val?: string | null) => {
    const clean = String(val || '').trim().toLowerCase();
    if (clean && !GENERIC_ASSIGNEE_PLACEHOLDERS.has(clean)) assignedIds.push(clean);
  };
  const collectTextValue = (val?: string | null) => {
    const raw = String(val || '').trim();
    if (!raw) return;
    raw
      .split(/[,;/]+/)
      .map((part) => part.trim())
      .filter(Boolean)
      .forEach((part) => {
        if (part.includes('@')) {
          assignedEmails.push(part.toLowerCase());
        } else {
          const norm = normalizeAssigneeName(part);
          if (norm && !GENERIC_ASSIGNEE_PLACEHOLDERS.has(norm)) {
            assignedNames.push(norm);
          }
        }
      });
  };

  if (hearing) {
    collectTextValue(hearing.leadCounsel);
    (hearing.assignedAdvocates || []).forEach((adv) => collectTextValue(adv));
  }

  if (linkedCase) {
    collectId(linkedCase.person_in_conduct_id);
    (linkedCase.person_in_conduct_ids || []).forEach((id) => collectId(id));
    collectId(linkedCase.employee_id);
    collectId(linkedCase.lead_advocate_id);

    collectTextValue(linkedCase.leadAdvocate);
    (linkedCase.assistingAdvocates || []).forEach((adv) => collectTextValue(adv));
    collectTextValue(linkedCase.person_in_conduct);
    (linkedCase.persons_in_conduct || []).forEach((p) => collectTextValue(p));
    collectTextValue((linkedCase as any).assignedLawyer);
  }

  const hasExplicitAssignees =
    assignedIds.length > 0 || assignedEmails.length > 0 || assignedNames.length > 0;

  if (hasExplicitAssignees) {
    if (assignedIds.some((id) => userIdentity.ids.has(id))) return true;
    if (assignedEmails.some((email) => userIdentity.emails.has(email))) return true;
    if (assignedNames.some((name) => matchesPersonName(userIdentity.names, name))) return true;
    return false;
  }

  // Fallback when no specific counsel/person in conduct is assigned: scope strictly to branch context
  const itemBranchId = hearing?.branchId || linkedCase?.branchId;
  const itemBranchName = linkedCase?.branchName;
  if (!itemBranchId && !itemBranchName) {
    return false;
  }

  if (!userBranchId && !userBranchName) {
    if (activeBranchFilter && activeBranchFilter !== 'all') {
      return matchesBranchScope(
        itemBranchId,
        itemBranchName,
        activeBranchFilter,
        userBranchId,
        userBranchName,
        false,
        true
      );
    }
    return isSuperAdmin;
  }

  return matchesBranchScope(
    itemBranchId,
    itemBranchName,
    activeBranchFilter,
    userBranchId,
    userBranchName,
    false,
    true
  );
}

export function getAlertReadStorageKey(userId?: string | null, userEmail?: string | null): string {
  const userKey = userId || userEmail || 'staff';
  return `mk_read_unified_alerts_v1_${String(userKey).toLowerCase()}`;
}

export function loadReadAlertIds(storageKey: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function persistReadAlertIds(storageKey: string, ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(ids));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Evaluates all configured Notification Rules (RBAC, lead-time window, past-date exclusion,
 * branch scoping, category toggles, and priority ordering) to produce the unified notification feed.
 */
export function evaluateNotificationRules(
  params: EvaluateNotificationRulesParams
): {
  rules: NotificationRulesConfig;
  allItems: UnifiedNotificationItem[];
  unreadItems: UnifiedNotificationItem[];
  latestUnread: UnifiedNotificationItem | null;
} {
  const rules = resolveNotificationRules(params.rules);
  const readSet = new Set(params.readAlertIds);
  const todayIso = getLocalTodayIso();
  const items: UnifiedNotificationItem[] = [];

  // 0. Firm Announcements (remain visible/delivered to all staff)
  if (Array.isArray(params.announcements) && params.announcements.length > 0) {
    params.announcements.forEach((ann) => {
      if (ann.isSeed) return;

      const alertId = `announcement_${ann.id}`;
      const isUrgent = ann.priority === 'Urgent';
      const createdAtMs = new Date(ann.createdAtIso || 0).getTime() || Date.now();

      items.push({
        id: alertId,
        category: 'announcement',
        priority: 1,
        unread: !readSet.has(alertId),
        code: isUrgent ? 'URGENT NOTICE' : 'ANNOUNCEMENT',
        badgeLabel: isUrgent ? 'Urgent' : ann.pinned ? 'Pinned' : ann.category,
        badgeTone: isUrgent ? 'danger' : 'gold',
        title: ann.title,
        subtitle: `By ${ann.issuer}${ann.issuerRole ? ` · ${ann.issuerRole}` : ''} · ${ann.branchScope}`,
        body: ann.body,
        timestampLabel: formatAnnouncementTimestamp(ann.createdAtIso, ann.date),
        targetTab: 'announcements',
        createdAtMs,
      });
    });
  }

  // 1. Cash Requisition Submission & Decision Notifications (strictly scoped to requester & approver)
  const reqTargetTab: UnifiedNotificationItem['targetTab'] = params.canAccessCashRequisitions
    ? 'cash_requisitions'
    : params.canAccessHr
    ? 'hr'
    : 'my_workspace';
  const reqTargetHrSubTab =
    !params.canAccessCashRequisitions && params.canAccessHr ? 'erequisition' : undefined;

  if (rules.enableCashRequisitionAlerts && params.currentUserIdentity) {
    params.decisionNotifications.forEach((n) => {
      const matchedUser = isRequisitionNotificationForUser(n, {
        ...params.currentUserIdentity,
        directoryUsers: params.directoryUsers,
      });
      if (!matchedUser) return;

      const alertId = `req_notif_${n.id}`;
      const isSubmissionAlert =
        n.eventType === 'submitted' || n.status === 'Pending Approval';
      const isDeclined = n.status === 'Declined' || n.status === 'Denied';
      const badgeTone: UnifiedNotificationItem['badgeTone'] = isSubmissionAlert
        ? 'gold'
        : isDeclined
        ? 'danger'
        : n.status === 'Approved'
        ? 'success'
        : 'warning';
      const resolvedTargetTab: UnifiedNotificationItem['targetTab'] =
        isSubmissionAlert && params.canAccessApprovals ? 'approvals' : reqTargetTab;

      items.push({
        id: alertId,
        category: 'requisition',
        priority: isSubmissionAlert || isDeclined ? 1 : 2,
        unread: Boolean(n.unread) && !readSet.has(alertId),
        code: n.referenceCode,
        badgeLabel: n.status,
        badgeTone,
        title: isSubmissionAlert
          ? 'eRequisition Approval Needed'
          : `Cash Requisition ${n.status}`,
        subtitle: isSubmissionAlert
          ? `For ${n.assignedApproverName || n.recipientName} · Requested by ${n.actorName}`
          : `For ${n.recipientName} · By ${n.actorName}`,
        body: isSubmissionAlert ? n.reason : `Reason: "${n.reason}"`,
        timestampLabel: n.createdAt,
        targetTab: resolvedTargetTab,
        targetHrSubTab: resolvedTargetTab === 'hr' ? reqTargetHrSubTab : undefined,
        requisitionNotificationId: n.id,
        requisitionId: n.requisitionId,
        createdAtMs: n.createdAt ? new Date(n.createdAt.replace(' ', 'T')).getTime() || undefined : undefined,
      });
    });
  }

  // 1b. Leave Workflow & All-Staff Leave-Start Notifications (visible to targeted actors and all staff)
  if (Array.isArray(params.leaveNotifications) && params.leaveNotifications.length > 0 && params.currentUserIdentity) {
    params.leaveNotifications.forEach((ln) => {
      if (!isLeaveNotificationForUser(ln, params.currentUserIdentity)) return;
      const alertId = `leave_notif_${ln.id}`;
      const isRead =
        readSet.has(alertId) || isLeaveNotificationReadByUser(ln, params.currentUserIdentity);
      const isReviewNeeded =
        ln.type === 'level1_review_requested' || ln.type === 'final_review_requested';
      const isRejected = ln.type === 'leave_rejected';
      items.push({
        id: alertId,
        category: 'leave',
        priority: isReviewNeeded || isRejected ? 1 : 2,
        unread: !isRead,
        code:
          ln.type === 'staff_on_leave_started'
            ? 'ON LEAVE'
            : isReviewNeeded
            ? 'LEAVE REVIEW'
            : 'LEAVE UPDATE',
        badgeLabel: ln.badgeLabel,
        badgeTone: ln.badgeTone,
        title: ln.title,
        subtitle: ln.subtitle,
        body: ln.body,
        timestampLabel: ln.createdAt ? ln.createdAt.slice(0, 10) : todayIso,
        targetTab: isReviewNeeded && params.canAccessApprovals ? 'approvals' : 'my_workspace',
        leaveRequestId: ln.leaveRequestId,
        leaveNotificationId: ln.id,
        leaveNotificationType: ln.type,
        createdAtMs: ln.createdAtMs,
      });
    });
  }

  // 2. Restricted Pending Approval Queue Alert (Approver-only RBAC-enforced)
  const canViewApprovalsAlert =
    params.canAccessApprovals !== undefined
      ? params.canAccessApprovals
      : params.canAccessRestrictedWorkflow;
  if (
    canViewApprovalsAlert &&
    rules.enableApprovalAlerts &&
    params.approvalsBadgeCount > 0
  ) {
    const approvalAlertId = `approvals_queue_${todayIso}_${params.approvalsBadgeCount}`;
    items.push({
      id: approvalAlertId,
      category: 'approval',
      priority: 2,
      unread: !readSet.has(approvalAlertId),
      code: 'APPROVALS',
      badgeLabel: `${params.approvalsBadgeCount} Pending`,
      badgeTone: 'gold',
      title: 'Pending Workflow Approvals',
      subtitle: 'Action required in Approvals Queue',
      body: `${params.approvalsBadgeCount} item${params.approvalsBadgeCount === 1 ? '' : 's'} awaiting executive review or sign-off.`,
      timestampLabel: `Active · ${todayIso}`,
      targetTab: 'approvals',
    });
  }

  // 3. Upcoming Court Hearings & Case Filing Deadlines (targeted to assigned counsel/persons in conduct or branch context)
  if (rules.enableHearingAlerts) {
    const seenCaseDates = new Set<string>();
    const targetedUserIdentity = buildTargetedUserIdentity(
      params.currentUserIdentity,
      params.directoryUsers
    );

    params.hearings.forEach((h) => {
      if (h.status !== 'Scheduled') return;
      const isoDate = parseIsoDateOnly(h.hearingDate);
      if (!isoDate) return;

      const daysUntil = diffDaysFromToday(isoDate, todayIso);
      if (rules.excludePastHearings && daysUntil < 0) return;
      if (daysUntil > rules.hearingLeadDays) return;

      const linkedCase = params.cases.find(
        (c) => c.id === h.caseId || (c.suitNumber && h.suitNumber && c.suitNumber === h.suitNumber)
      );

      if (
        !matchesTargetedCaseOrHearingRecipient(
          h,
          linkedCase,
          targetedUserIdentity,
          params.selectedBranchFilter,
          params.userBranchId,
          params.userBranchName,
          params.isSuperAdmin
        )
      ) {
        return;
      }

      if (linkedCase?.id) {
        seenCaseDates.add(`${linkedCase.id}__${isoDate}`);
      }
      if (h.suitNumber) {
        seenCaseDates.add(`${h.suitNumber.toLowerCase()}__${isoDate}`);
      }

      const alertId = `hearing_${h.id}_${isoDate}`;
      const isToday = daysUntil === 0;
      const isOverdue = daysUntil < 0;
      const timingLabel = isToday
        ? 'Today'
        : isOverdue
        ? `${Math.abs(daysUntil)}d overdue`
        : daysUntil === 1
        ? 'Tomorrow'
        : `In ${daysUntil} days`;

      items.push({
        id: alertId,
        category: 'hearing',
        priority: isToday || isOverdue ? 1 : 3,
        unread: !readSet.has(alertId),
        code: h.suitNumber || linkedCase?.case_number || 'COURT DATE',
        badgeLabel: timingLabel,
        badgeTone: isToday || isOverdue ? 'danger' : 'gold',
        title: h.caseTitle || linkedCase?.title || 'Scheduled Court Appearance',
        subtitle: `${isoDate}${h.hearingTime ? ` · ${h.hearingTime}` : ''}`,
        body: `${h.hearingPurpose || 'Court Hearing'} · ${h.courtName || linkedCase?.court || 'Court Registry'}`,
        timestampLabel: `${isoDate} (${timingLabel})`,
        targetTab: 'causelist',
        daysUntil,
      });
    });

    // Also include active cases whose nextHearingDate / hearing_date falls in the lead window (not already in court_hearings)
    params.cases.forEach((c) => {
      const statusLower = String(c.status || '').toLowerCase();
      if (statusLower === 'closed' || statusLower === 'accomplished' || statusLower === 'archived') {
        return;
      }
      const isoDate = parseIsoDateOnly(c.nextHearingDate || c.hearing_date);
      if (!isoDate) return;

      const daysUntil = diffDaysFromToday(isoDate, todayIso);
      if (rules.excludePastHearings && daysUntil < 0) return;
      if (daysUntil > rules.hearingLeadDays) return;

      const refKey = (c.suitNumber || c.case_number || '').toLowerCase();
      if (seenCaseDates.has(`${c.id}__${isoDate}`) || (refKey && seenCaseDates.has(`${refKey}__${isoDate}`))) {
        return;
      }

      if (
        !matchesTargetedCaseOrHearingRecipient(
          undefined,
          c,
          targetedUserIdentity,
          params.selectedBranchFilter,
          params.userBranchId,
          params.userBranchName,
          params.isSuperAdmin
        )
      ) {
        return;
      }

      const alertId = `case_deadline_${c.id}_${isoDate}`;
      const isToday = daysUntil === 0;
      const isOverdue = daysUntil < 0;
      const timingLabel = isToday
        ? 'Today'
        : isOverdue
        ? `${Math.abs(daysUntil)}d overdue`
        : daysUntil === 1
        ? 'Tomorrow'
        : `In ${daysUntil} days`;

      items.push({
        id: alertId,
        category: 'hearing',
        priority: isToday || isOverdue ? 1 : 3,
        unread: !readSet.has(alertId),
        code: c.case_number || c.suitNumber || 'MATTER',
        badgeLabel: timingLabel,
        badgeTone: isToday || isOverdue ? 'danger' : 'gold',
        title: c.title || 'Upcoming Matter Deadline',
        subtitle: `${isoDate} · ${c.branchName || 'Firm Matter'}`,
        body: `${c.nextHearingPurpose || 'Scheduled Appearance / Deadline'} · ${c.court || 'Court Registry'}`,
        timestampLabel: `${isoDate} (${timingLabel})`,
        targetTab: 'causelist',
        daysUntil,
      });
    });
  }

  // Sort: Unread first, then priority (1 -> 2 -> 3), then newest announcements first, then soonest hearing daysUntil ascending
  items.sort((a, b) => {
    if (a.unread !== b.unread) return a.unread ? -1 : 1;
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.category === 'announcement' && b.category !== 'announcement') return -1;
    if (b.category === 'announcement' && a.category !== 'announcement') return 1;
    if (a.createdAtMs !== undefined && b.createdAtMs !== undefined && a.createdAtMs !== b.createdAtMs) {
      return b.createdAtMs - a.createdAtMs;
    }
    if (a.daysUntil !== undefined && b.daysUntil !== undefined && a.daysUntil !== b.daysUntil) {
      return a.daysUntil - b.daysUntil;
    }
    return 0;
  });

  const unreadItems = items.filter((item) => item.unread);
  const latestUnread = unreadItems[0] ?? null;

  return {
    rules,
    allItems: items,
    unreadItems,
    latestUnread,
  };
}
