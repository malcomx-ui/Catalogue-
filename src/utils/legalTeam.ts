import { Branch, CaseItem, CourtHearing, User, CANONICAL_ROLE_TITLES, resolveRoleDisplayTitle } from '../types';
import {
  caseMatchesStaffMember,
  extractCaseAdvocateNames,
  hearingMatchesStaffMember,
  isCaseConcludedOrClosed,
  personNameMatchesStrict,
  type StaffCaseIdentity,
} from './staffCaseMatching';
import { getTodayEatDateKey } from './upcomingCases';

export interface LegalTeamMember {
  key: string; // deterministic slug or user id used in /legal-team/:key
  id?: string;
  employeeId?: string;
  userId?: string;
  name: string;
  email?: string;
  role: string;
  roleTitle: string;
  branchId?: string;
  branchName: string;
  advocateRollNo?: string;
  isSuspended?: boolean;
  totalCasesCount: number;
  activeCasesCount: number;
  closedCasesCount: number;
  upcomingHearingsCount: number;
}

export function slugifyStaffKey(nameOrId: string): string {
  return String(nameOrId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'staff-member';
}

export function normalizePersonName(name?: string | null): string {
  return String(name || '')
    .replace(/^(counsel|advocate|adv\.?|mr\.?|mrs\.?|ms\.?|dr\.?|hon\.?)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function isCaseClosedOrArchived(c: CaseItem): boolean {
  return isCaseConcludedOrClosed(c);
}

export function extractCaseCounselNames(c: CaseItem): string[] {
  return extractCaseAdvocateNames(c);
}

export function doesCaseMatchMember(
  c: CaseItem,
  member: Pick<LegalTeamMember, 'name'> & Partial<Pick<LegalTeamMember, 'id' | 'employeeId' | 'userId' | 'email'>>
): boolean {
  const identity: StaffCaseIdentity = {
    id: member.id,
    employeeId: member.employeeId,
    userId: member.userId,
    name: member.name,
    email: member.email,
  };
  return caseMatchesStaffMember(c, identity);
}

export function buildLegalTeamDirectory(params: {
  availableUsers: User[];
  cases: CaseItem[];
  hearings: CourtHearing[];
  branches: Branch[];
  canViewAllBranches: boolean;
  userBranchId?: string;
  userBranchName?: string;
}): LegalTeamMember[] {
  const {
    availableUsers,
    cases,
    hearings,
    branches,
    canViewAllBranches,
    userBranchId,
    userBranchName,
  } = params;

  const todayStr = getTodayEatDateKey();

  const scopedCases = canViewAllBranches
    ? cases
    : cases.filter((c) => {
        const targetBranch = branches.find((b) => b.id === userBranchId);
        const targetCity = targetBranch?.city?.toLowerCase() || '';
        const targetName = (targetBranch?.name || userBranchName || '').toLowerCase();
        const bName = (c.branch || c.branchName || '').toLowerCase();
        return (
          (userBranchId && c.branchId === userBranchId) ||
          (targetCity && bName.includes(targetCity)) ||
          (targetName && bName.includes(targetName))
        );
      });

  const byNormalizedName = new Map<string, LegalTeamMember>();

  // 1. Seed with registered firm users
  availableUsers.forEach((u) => {
    if (!u || !u.name) return;
    if (!canViewAllBranches && userBranchId && u.branchId && u.branchId !== userBranchId) {
      return;
    }
    const norm = normalizePersonName(u.name);
    if (!norm) return;

    const branchObj = branches.find((b) => b.id === u.branchId);
    const resolvedBranchName = u.branchName || branchObj?.name || 'Kampala Central (Head Office)';
    const roleLabel = resolveRoleDisplayTitle(u.role, u.roleTitle, u.roleId);

    byNormalizedName.set(norm, {
      key: slugifyStaffKey(u.name),
      id: u.id,
      employeeId: (u as any).employeeId || (u as any).employee_id,
      userId: (u as any).userId || u.id,
      name: u.name.trim(),
      email: u.email,
      role: String(u.role || 'lawyer'),
      roleTitle: roleLabel,
      branchId: u.branchId,
      branchName: resolvedBranchName,
      advocateRollNo: u.advocateRollNo,
      isSuspended: u.isSuspended,
      totalCasesCount: 0,
      activeCasesCount: 0,
      closedCasesCount: 0,
      upcomingHearingsCount: 0,
    });
  });

  // 2. Merge branch directory staff if not yet present
  branches.forEach((b) => {
    if (!canViewAllBranches && userBranchId && b.id !== userBranchId) return;
    (b.staff || []).forEach((s) => {
      const norm = normalizePersonName(s.name);
      if (!norm || byNormalizedName.has(norm)) return;
      byNormalizedName.set(norm, {
        key: slugifyStaffKey(s.name),
        id: s.id,
        employeeId: s.employeeId || s.id,
        name: s.name.trim(),
        email: s.email,
        role: s.role,
        roleTitle: resolveRoleDisplayTitle(s.role, s.roleTitle),
        branchId: b.id,
        branchName: b.name,
        advocateRollNo: s.advocateRollNo,
        totalCasesCount: 0,
        activeCasesCount: 0,
        closedCasesCount: 0,
        upcomingHearingsCount: 0,
      });
    });
  });

  // 3. Ensure any counsel listed on scoped cases (including 2nd, 3rd, 4th+ advocates) who aren't in users/branches yet get a directory entry
  scopedCases.forEach((c) => {
    const counselNames = extractCaseCounselNames(c);
    counselNames.forEach((rawName) => {
      const norm = normalizePersonName(rawName);
      if (!norm || byNormalizedName.has(norm)) return;

      // Avoid duplicating an existing member whose strict name already matches
      const alreadyMatched = Array.from(byNormalizedName.values()).some((m) =>
        personNameMatchesStrict(rawName, m.name, m.email)
      );
      if (alreadyMatched) return;

      byNormalizedName.set(norm, {
        key: slugifyStaffKey(rawName),
        name: rawName.trim(),
        role: 'lawyer',
        roleTitle: CANONICAL_ROLE_TITLES.lawyer,
        branchId: c.branchId,
        branchName: c.branchName || c.branch || 'Kampala Central (Head Office)',
        totalCasesCount: 0,
        activeCasesCount: 0,
        closedCasesCount: 0,
        upcomingHearingsCount: 0,
      });
    });
  });

  // 4. Compute exact case counts & upcoming hearings per member using canonical multi-advocate + ID matching
  const members = Array.from(byNormalizedName.values());
  members.forEach((m) => {
    const identity: StaffCaseIdentity = {
      id: m.id,
      employeeId: m.employeeId,
      userId: m.userId,
      name: m.name,
      email: m.email,
    };

    const matchedCases = scopedCases.filter((c) => caseMatchesStaffMember(c, identity));
    const matchedCaseIds = new Set(matchedCases.map((c) => c.id));
    m.totalCasesCount = matchedCases.length;
    m.closedCasesCount = matchedCases.filter((c) => isCaseConcludedOrClosed(c)).length;
    m.activeCasesCount = m.totalCasesCount - m.closedCasesCount;

    const hearingIds = new Set<string>();
    hearings.forEach((h) => {
      if (h.hearingDate && h.hearingDate >= todayStr && h.status === 'Scheduled') {
        if (hearingMatchesStaffMember(h, identity, matchedCaseIds)) {
          hearingIds.add(h.id);
        }
      }
    });
    m.upcomingHearingsCount = hearingIds.size;
  });

  return members.sort((a, b) => {
    if (b.activeCasesCount !== a.activeCasesCount) return b.activeCasesCount - a.activeCasesCount;
    if (b.totalCasesCount !== a.totalCasesCount) return b.totalCasesCount - a.totalCasesCount;
    return a.name.localeCompare(b.name);
  });
}

export function findLegalTeamMemberByKey(
  members: LegalTeamMember[],
  key: string | null | undefined
): LegalTeamMember | null {
  if (!key) return null;
  const cleanKey = key.trim().toLowerCase();
  return (
    members.find(
      (m) =>
        m.key.toLowerCase() === cleanKey ||
        (m.id && m.id.toLowerCase() === cleanKey) ||
        normalizePersonName(m.name) === normalizePersonName(key)
    ) || null
  );
}
