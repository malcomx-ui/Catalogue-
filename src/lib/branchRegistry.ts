export interface CanonicalBranchInfo {
  id: string;
  name: string;
  city: string;
  code: string;
}

export const CANONICAL_BRANCH_REGISTRY: Record<string, CanonicalBranchInfo> = {
  'kla-hq': {
    id: 'kla-hq',
    name: 'Kampala Central (Head Office)',
    city: 'Kampala',
    code: 'KLA',
  },
  'ftp-reg': {
    id: 'ftp-reg',
    name: 'Fort Portal Regional Office',
    city: 'Fort Portal',
    code: 'FTP',
  },
  'mbr-reg': {
    id: 'mbr-reg',
    name: 'Mbarara Regional Office',
    city: 'Mbarara',
    code: 'MBR',
  },
  'msk-reg': {
    id: 'msk-reg',
    name: 'Masaka Regional Office',
    city: 'Masaka',
    code: 'MSK',
  },
  'jnj-reg': {
    id: 'jnj-reg',
    name: 'Jinja Regional Office',
    city: 'Jinja',
    code: 'JNJ',
  },
  'glu-reg': {
    id: 'glu-reg',
    name: 'Gulu Regional Office',
    city: 'Gulu',
    code: 'GLU',
  },
  'msn-reg': {
    id: 'msn-reg',
    name: 'Masindi Regional Office',
    city: 'Masindi',
    code: 'MSN',
  },
};

export function resolveCanonicalBranchId(branchId?: string | null, branchName?: string | null): string {
  const cleanId = String(branchId || '').trim();
  if (cleanId && CANONICAL_BRANCH_REGISTRY[cleanId]) {
    return cleanId;
  }
  if (cleanId && (cleanId.startsWith('br-') || ['kla-hq', 'ftp-reg', 'mbr-reg', 'msk-reg', 'jnj-reg', 'glu-reg', 'msn-reg'].includes(cleanId))) {
    return cleanId;
  }

  const clean = `${branchName || ''} ${branchId || ''}`.toLowerCase();
  if (clean.includes('fort') || clean.includes('portal')) return 'ftp-reg';
  if (clean.includes('gulu')) return 'glu-reg';
  if (clean.includes('jinja')) return 'jnj-reg';
  if (clean.includes('kampala') || clean.includes('head office') || clean.includes('hq') || clean.includes('kla')) return 'kla-hq';
  if (clean.includes('masaka')) return 'msk-reg';
  if (clean.includes('masindi')) return 'msn-reg';
  if (clean.includes('mbarara')) return 'mbr-reg';

  if (cleanId && cleanId !== 'all') {
    return cleanId;
  }
  return 'kla-hq';
}

export function resolveCanonicalBranchMeta(
  branchId?: string | null,
  branchName?: string | null
): { id: string; name: string; city: string; code: string } {
  const resolvedId = resolveCanonicalBranchId(branchId, branchName);
  const found = CANONICAL_BRANCH_REGISTRY[resolvedId];
  if (found) {
    return { ...found };
  }
  const cleanName = String(branchName || '').trim();
  const city = cleanName ? cleanName.replace(/\s*Regional\s*Office/gi, '').replace(/\s*\(Head Office\)/gi, '').trim() : 'Kampala';
  const code = city.substring(0, 3).toUpperCase();
  return {
    id: resolvedId || 'kla-hq',
    name: cleanName || resolvedId || 'Kampala Central (Head Office)',
    city: city || 'Kampala',
    code: code || 'KLA',
  };
}

export function isFirmBranchName(branchLabel?: string | null): boolean {
  const clean = String(branchLabel || '').toLowerCase().trim();
  if (!clean) return false;
  if (CANONICAL_BRANCH_REGISTRY[clean] || clean.startsWith('br-')) {
    return true;
  }
  const canonicalTokens = ['kampala', 'head office', 'fort portal', 'mbarara', 'masaka', 'jinja', 'gulu', 'masindi'];
  return (
    clean.includes('regional office') ||
    clean.includes('head office') ||
    clean.endsWith('office') ||
    canonicalTokens.some((tok) => clean === tok || clean === `${tok} office` || clean === `${tok} regional office`)
  );
}

export interface CanonicalFirmBranchSeed {
  id: string;
  branch_id: string;
  code: string;
  name: string;
  branch_name: string;
  city: string;
  region: string;
  address: string;
  phone: string;
  email: string;
  isHeadquarters: boolean;
  is_active: boolean;
}

export const CANONICAL_FIRM_BRANCH_SEEDS: CanonicalFirmBranchSeed[] = [
  {
    id: 'kla-hq',
    branch_id: 'kla-hq',
    code: 'KLA',
    name: 'Kampala Office',
    branch_name: 'Kampala Central (Head Office)',
    city: 'Kampala',
    region: 'Central',
    address: 'Millennium Plaza, 2nd Floor, Plot 69 Spring Road, Bugolobi',
    phone: '+256 414 250 890',
    email: '',
    isHeadquarters: true,
    is_active: true,
  },
  {
    id: 'ftp-reg',
    branch_id: 'ftp-reg',
    code: 'FTP',
    name: 'Fort Portal Office',
    branch_name: 'Fort Portal Regional Office',
    city: 'Fort Portal',
    region: 'Western',
    address: 'Plot 12 Lugard Road, Rwenzori Commercial Chambers',
    phone: '+256 483 422 150',
    email: '',
    isHeadquarters: false,
    is_active: true,
  },
  {
    id: 'mbr-reg',
    branch_id: 'mbr-reg',
    code: 'MBR',
    name: 'Mbarara Office',
    branch_name: 'Mbarara Regional Office',
    city: 'Mbarara',
    region: 'Western',
    address: 'Plot 4 High Street, Ankole Kingdom Plaza',
    phone: '+256 485 420 310',
    email: '',
    isHeadquarters: false,
    is_active: true,
  },
  {
    id: 'msk-reg',
    branch_id: 'msk-reg',
    code: 'MSK',
    name: 'Masaka Office',
    branch_name: 'Masaka Regional Office',
    city: 'Masaka',
    region: 'Central',
    address: 'Plot 24 Elgin Road, Greater Masaka Arcade',
    phone: '+256 481 421 990',
    email: '',
    isHeadquarters: false,
    is_active: true,
  },
  {
    id: 'jnj-reg',
    branch_id: 'jnj-reg',
    code: 'JNJ',
    name: 'Jinja Office',
    branch_name: 'Jinja Regional Office',
    city: 'Jinja',
    region: 'Eastern',
    address: 'Plot 32 Main Street, Nile Crescent Building',
    phone: '+256 434 120 750',
    email: '',
    isHeadquarters: false,
    is_active: true,
  },
  {
    id: 'glu-reg',
    branch_id: 'glu-reg',
    code: 'GLU',
    name: 'Gulu Office',
    branch_name: 'Gulu Regional Office',
    city: 'Gulu',
    region: 'Northern',
    address: 'Plot 18 Awere Road, Northern Circuit Towers',
    phone: '+256 471 432 890',
    email: '',
    isHeadquarters: false,
    is_active: true,
  },
  {
    id: 'msn-reg',
    branch_id: 'msn-reg',
    code: 'MSN',
    name: 'Masindi Office',
    branch_name: 'Masindi Regional Office',
    city: 'Masindi',
    region: 'Western',
    address: 'Plot 8 Commercial Street, Bunyoro Commercial Chambers',
    phone: '+256 465 420 180',
    email: '',
    isHeadquarters: false,
    is_active: true,
  },
];

export const CANONICAL_FIRM_BRANCH_SEED_MAP: Record<string, CanonicalFirmBranchSeed> =
  CANONICAL_FIRM_BRANCH_SEEDS.reduce<Record<string, CanonicalFirmBranchSeed>>((acc, item) => {
    acc[item.id] = item;
    return acc;
  }, {});

export function getCanonicalBranchMatchKey(input: {
  id?: string | null;
  branch_id?: string | null;
  code?: string | null;
  slug?: string | null;
  name?: string | null;
  branch_name?: string | null;
  city?: string | null;
  region?: string | null;
}): string {
  const rawId = String(input.branch_id || input.slug || input.id || '').trim();
  const rawCode = String(input.code || '').trim().toLowerCase();
  const rawName = String(input.name || input.branch_name || input.city || '').trim();
  const combined = `${rawId} ${rawCode} ${rawName} ${String(input.branch_name || '')} ${String(input.city || '')}`.toLowerCase();

  if (rawId && CANONICAL_BRANCH_REGISTRY[rawId]) {
    return rawId;
  }
  if (rawCode === 'kla' || combined.includes('kampala') || combined.includes('head office') || /\bkla\b/.test(combined)) {
    return 'kla-hq';
  }
  if (rawCode === 'ftp' || combined.includes('fort portal') || combined.includes('fort-portal') || /\bftp\b/.test(combined)) {
    return 'ftp-reg';
  }
  if (rawCode === 'mbr' || combined.includes('mbarara') || /\bmbr\b/.test(combined)) {
    return 'mbr-reg';
  }
  if (rawCode === 'msk' || combined.includes('masaka') || /\bmsk\b/.test(combined)) {
    return 'msk-reg';
  }
  if (rawCode === 'jnj' || combined.includes('jinja') || /\bjnj\b/.test(combined)) {
    return 'jnj-reg';
  }
  if (rawCode === 'glu' || combined.includes('gulu') || /\bglu\b/.test(combined)) {
    return 'glu-reg';
  }
  if (rawCode === 'msn' || combined.includes('masindi') || /\bmsn\b/.test(combined)) {
    return 'msn-reg';
  }

  if (rawId && (rawId.startsWith('br-') || rawId.includes('-'))) {
    return rawId.toLowerCase();
  }
  const normalizedName = rawName
    .toLowerCase()
    .replace(/\b(regional|central|head|branch|office)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (normalizedName) return `custom:${normalizedName}`;
  if (rawCode) return `code:${rawCode}`;
  return rawId.toLowerCase();
}

export const FIRM_DEPARTMENTS: readonly string[] = [
  'Litigation & Dispute Resolution',
  'Banking & Securities',
  'Corporate & Commercial',
  'Real Estate & Conveyancing',
  'Debt Recovery',
  'Administration & Finance',
  'Operations & Registry',
  'Human Resources',
];

export interface BranchLabelCandidate {
  id?: string | null;
  branch_id?: string | null;
  code?: string | null;
  name?: string | null;
  branch_name?: string | null;
  city?: string | null;
}

export function isOfficeBranchStationName(
  label?: string | null,
  extraBranches?: BranchLabelCandidate[]
): boolean {
  const clean = String(label || '').trim().toLowerCase();
  if (!clean) return false;
  if (isFirmBranchName(clean)) return true;
  if (
    clean === 'unassigned' ||
    clean === 'unassigned station' ||
    clean === 'firm-wide' ||
    clean === 'all branches' ||
    clean.includes('regional office') ||
    clean.includes('head office') ||
    clean.endsWith(' office') ||
    clean.endsWith(' branch') ||
    clean.endsWith(' hq')
  ) {
    return true;
  }

  for (const seed of CANONICAL_FIRM_BRANCH_SEEDS) {
    const candidates = [
      seed.id,
      seed.branch_id,
      seed.code,
      seed.name,
      seed.branch_name,
      seed.city,
      `${seed.city} hq`,
      `${seed.city} central`,
      `${seed.city} branch`,
    ];
    if (candidates.some((c) => c && clean === c.trim().toLowerCase())) {
      return true;
    }
  }

  if (Array.isArray(extraBranches)) {
    for (const b of extraBranches) {
      if (!b) continue;
      const candidates = [b.id, b.branch_id, b.code, b.name, b.branch_name, b.city];
      if (candidates.some((c) => c && clean === String(c).trim().toLowerCase())) {
        return true;
      }
    }
  }

  return false;
}

export function resolveFirmDepartment(
  rawDepartment?: string | null,
  fallbackRoleOrTitle?: string | null,
  extraBranches?: BranchLabelCandidate[]
): string {
  const clean = String(rawDepartment || '').trim();
  if (clean && !isOfficeBranchStationName(clean, extraBranches)) {
    const lower = clean.toLowerCase();
    const canonicalMatch = FIRM_DEPARTMENTS.find((d) => d.toLowerCase() === lower);
    if (canonicalMatch) return canonicalMatch;

    if (lower === 'litigation & debt recovery') return 'Litigation & Dispute Resolution';
    if (lower === 'commercial & corporate') return 'Corporate & Commercial';
    if (lower === 'finance & administration' || lower === 'admin & finance') {
      return 'Administration & Finance';
    }
    if (lower === 'registry' || lower === 'operations') return 'Operations & Registry';
    if (lower === 'hr') return 'Human Resources';
  }

  const roleHint = String(fallbackRoleOrTitle || '').toLowerCase();
  if (roleHint.includes('finance') || roleHint.includes('administration') || roleHint.includes('account')) {
    return 'Administration & Finance';
  }
  if (roleHint.includes('human resource') || /\bhr\b/.test(roleHint)) {
    return 'Human Resources';
  }
  if (roleHint.includes('clerk') || roleHint.includes('registry') || roleHint.includes('operations')) {
    return 'Operations & Registry';
  }
  if (roleHint.includes('debt')) {
    return 'Debt Recovery';
  }
  if (roleHint.includes('real estate') || roleHint.includes('conveyanc')) {
    return 'Real Estate & Conveyancing';
  }
  if (roleHint.includes('banking') || roleHint.includes('mortgage') || roleHint.includes('securities')) {
    return 'Banking & Securities';
  }
  if (roleHint.includes('corporate') || roleHint.includes('commercial')) {
    return 'Corporate & Commercial';
  }
  return FIRM_DEPARTMENTS[0];
}


