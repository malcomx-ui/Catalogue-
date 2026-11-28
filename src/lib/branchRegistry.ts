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
