import express from 'express';
import type { Request, Response, Router } from 'express';
import { Pool } from 'pg';

export interface CanonicalBranch {
  id: string;
  name: string;
}

export interface CaseRequestActor {
  hasActor?: boolean;
  id?: string;
  name?: string;
  email?: string;
  roleId?: string;
  role?: string;
  roleTitle?: string;
  isSuperAdmin?: boolean;
  branchId?: string;
  branchName?: string;
}

export interface CasesRouterDeps {
  readDatabase: () => any;
  writeDatabase: (data: any) => boolean;
  resolveCanonicalBranch: (branchId?: string, branchName?: string) => CanonicalBranch;
  resolveActor?: (req: Request) => CaseRequestActor;
  resolveVerifiedActor?: (req: Request) => Promise<CaseRequestActor | null>;
  listPocketBaseCases?: (req: Request) => Promise<any[] | null>;
  updatePocketBaseCase?: (
    req: Request,
    id: string,
    rawUpdates: Record<string, any>
  ) => Promise<{
    handled: boolean;
    ok: boolean;
    status: number;
    data?: any;
    error?: string;
    source?: string;
  } | null>;
}

function isManagingPartnerRequestActor(actor?: CaseRequestActor | null): boolean {
  if (!actor) return false;
  const email = String(actor.email || '').trim().toLowerCase();
  if (email === 'infosightug@gmail.com') return false;
  if (actor.isSuperAdmin) return false;
  const role = String(actor.role || '').trim().toLowerCase();
  const roleId = String(actor.roleId || '').trim().toLowerCase();
  const roleTitle = String(actor.roleTitle || '').trim().toLowerCase();
  return (
    email === 'charlesmuhumuza@mkadvocates.ug' ||
    role === 'managing_partner' ||
    role === 'managing-partner' ||
    roleId === 'role-managing-partner' ||
    roleId === 'role_managing_partner' ||
    roleId === 'managing_partner' ||
    roleTitle === 'managing partner'
  );
}

const SERVER_JANET_EMAILS = new Set([
  'janetkemigisa@mkadvocates.ug',
  'janet.kemigisa@mkadvocates.ug',
  'janet_kemigisa@mkadvocates.ug',
  'jkemigisa@mkadvocates.ug',
]);

function isJanetKemigisaRequestActor(actor?: CaseRequestActor | null): boolean {
  if (!actor) return false;
  if (actor.isSuperAdmin) return false;
  const email = String(actor.email || '').trim().toLowerCase();
  if (email === 'infosightug@gmail.com' || email === 'charlesmuhumuza@mkadvocates.ug') {
    return false;
  }
  const actorId = String(actor.id || '').trim().toLowerCase();
  if (actorId && actorId.includes('janet') && actorId.includes('kemigisa')) {
    return true;
  }
  if (email) {
    if (SERVER_JANET_EMAILS.has(email)) return true;
    const compactLocal = (email.split('@')[0] || '').replace(/[._-]+/g, '');
    if (
      compactLocal === 'janetkemigisa' ||
      compactLocal === 'kemigisajanet' ||
      compactLocal === 'jkemigisa' ||
      (compactLocal.includes('janet') && compactLocal.includes('kemigisa'))
    ) {
      return true;
    }
  }
  const normalizedName = String(actor.name || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalizedName) {
    const tokens = normalizedName.split(' ').filter(Boolean);
    if (tokens.includes('janet') && tokens.includes('kemigisa')) {
      return true;
    }
  }
  return false;
}

const SERVER_BARBARA_USER_IDS = new Set(['user-finance-admin-barbara']);

const SERVER_BARBARA_EMAILS = new Set([
  'barbaranyangoma@mkadvocates.ug',
  'barbara.nyangoma@mkadvocates.ug',
  'barbara_nyangoma@mkadvocates.ug',
  'bnyangoma@mkadvocates.ug',
]);

function isBarbaraNyangomaRequestActor(actor?: CaseRequestActor | null): boolean {
  if (!actor) return false;
  if (actor.isSuperAdmin) return false;
  const email = String(actor.email || '').trim().toLowerCase();
  if (email === 'infosightug@gmail.com' || email === 'charlesmuhumuza@mkadvocates.ug') {
    return false;
  }
  const actorId = String(actor.id || '').trim().toLowerCase();
  if (
    actorId &&
    (SERVER_BARBARA_USER_IDS.has(actorId) ||
      (actorId.includes('barbara') && actorId.includes('nyangoma')))
  ) {
    return true;
  }
  if (email) {
    if (SERVER_BARBARA_EMAILS.has(email)) return true;
    const compactLocal = (email.split('@')[0] || '').replace(/[._-]+/g, '');
    if (
      compactLocal === 'barbaranyangoma' ||
      compactLocal === 'nyangomabarbara' ||
      compactLocal === 'bnyangoma' ||
      (compactLocal.includes('barbara') && compactLocal.includes('nyangoma'))
    ) {
      return true;
    }
  }
  const normalizedName = String(actor.name || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalizedName) {
    const tokens = normalizedName.split(' ').filter(Boolean);
    if (tokens.includes('barbara') && tokens.includes('nyangoma')) {
      return true;
    }
  }
  return false;
}

function isKampalaCaseEditAdminRequestActor(actor?: CaseRequestActor | null): boolean {
  if (!actor) return false;
  if (actor.isSuperAdmin) return false;
  const email = String(actor.email || '').trim().toLowerCase();
  if (email === 'infosightug@gmail.com') return false;
  return Boolean(
    isJanetKemigisaRequestActor(actor) ||
      isBarbaraNyangomaRequestActor(actor) ||
      isManagingPartnerRequestActor(actor)
  );
}

function isFinanceAssistantRequestActor(actor?: CaseRequestActor | null): boolean {
  if (!actor) return false;
  if (actor.isSuperAdmin) return false;
  const email = String(actor.email || '').trim().toLowerCase();
  if (email === 'infosightug@gmail.com') return false;
  if (isKampalaCaseEditAdminRequestActor(actor)) return false;
  const role = String(actor.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const title = String(actor.roleTitle || '').trim().toLowerCase();
  return (
    role === 'finance_assistant' ||
    role === 'role_finance_assistant' ||
    (title.includes('finance assistant') && !title.includes('admin'))
  );
}

const SERVER_NON_KAMPALA_BRANCH_IDS = new Set([
  'ftp-reg',
  'mbr-reg',
  'msk-reg',
  'jnj-reg',
  'glu-reg',
  'msn-reg',
]);

const SERVER_NON_KAMPALA_KEYWORDS = [
  'fort portal',
  'mbarara',
  'masaka',
  'jinja',
  'gulu',
  'masindi',
];

const SERVER_KAMPALA_BRANCH_IDS = new Set([
  'kla-hq',
  'kla_hq',
  'kla',
  'kampala',
  'kampala-office',
  'kampala_office',
  'kampala-hq',
  'kampala_hq',
  'kampala-branch',
  'kampala_branch',
]);

function isKampalaBranchServer(record?: Record<string, any> | string | null): boolean {
  if (!record) return false;
  const rawId =
    typeof record === 'string'
      ? ''
      : String(record.branchId || record.branch_id || '').trim();
  const rawName =
    typeof record === 'string'
      ? record.trim()
      : String(
          record.branchName ||
            record.branch_name ||
            record.branch ||
            record.assigned_branch ||
            ''
        ).trim();

  if (!rawId && !rawName) return false;

  const lowerId = rawId.toLowerCase();
  const lowerName = rawName.toLowerCase().replace(/\s+/g, ' ').trim();

  if (lowerId && SERVER_NON_KAMPALA_BRANCH_IDS.has(lowerId)) return false;
  if (lowerName && SERVER_NON_KAMPALA_KEYWORDS.some((kw) => lowerName.includes(kw))) return false;
  if (lowerId && SERVER_KAMPALA_BRANCH_IDS.has(lowerId)) return true;

  if (lowerName) {
    const stripped = lowerName
      .replace(/\bregional office\b/g, '')
      .replace(/\bhead office\b/g, '')
      .replace(/\boffice\b/g, '')
      .replace(/\bbranch\b/g, '')
      .replace(/\bcentral\b/g, '')
      .replace(/\bhq\b/g, '')
      .replace(/\bstation\b/g, '')
      .replace(/[()\-_.,/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (stripped === 'kampala' || stripped === 'kla' || /\bkampala\b/i.test(lowerName)) {
      return true;
    }
  }

  return false;
}

function isNoteOnlyCasePayload(payload: Record<string, any> | null | undefined): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const ignoredMetaKeys = new Set([
    'id',
    '_skipSupabaseSync',
    '_userId',
    '_userEmail',
    '_caseRef',
    '_mirrorOnly',
    '_previousId',
  ]);
  const allowedNoteKeys = new Set([
    'progressiveNotes',
    'progressive_notes',
    'lastUpdated',
    'updated_at',
  ]);
  const definedKeys = Object.keys(payload).filter(
    (k) => payload[k] !== undefined && !ignoredMetaKeys.has(k)
  );
  if (definedKeys.length === 0) return false;
  const hasNotesArray =
    Array.isArray(payload.progressiveNotes) || Array.isArray(payload.progressive_notes);
  return hasNotesArray && definedKeys.every((k) => allowedNoteKeys.has(k));
}

interface PostgresConnectionMeta {
  key: string;
  host: string;
  port: number;
  database?: string;
  user?: string;
  password?: string;
  ssl: false | { rejectUnauthorized: false };
  sslModeExplicitDisable: boolean;
  sslModeExplicitRequire: boolean;
}

const UNRESOLVABLE_DOCKER_PG_HOST = 'postgresql-database-uypzjjaqtowfn1cjf9mdue2p';
const DEFAULT_DB_HOST_IP = '65.21.179.190';

let cachedPool: Pool | null = null;
let cachedConnKey: string | null = null;
let cachedMeta: PostgresConnectionMeta | null = null;
let warnedMissingDbUrl = false;

const CREATE_CASES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS cases (
    id SERIAL PRIMARY KEY,
    assigned_branch TEXT,
    mk_case_no TEXT,
    suit_no TEXT,
    client_name TEXT,
    case_title TEXT,
    nature_of_case TEXT,
    status TEXT,
    date_of_instructions TEXT,
    court TEXT,
    district TEXT,
    lead_advocates TEXT,
    physical_file_location TEXT,
    target TEXT,
    subject_matter TEXT,
    notes TEXT,
    billing_status TEXT,
    payment_status TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
  );
`;

const INSERT_CASE_SQL = `
  INSERT INTO cases (
    assigned_branch,
    mk_case_no,
    suit_no,
    client_name,
    case_title,
    nature_of_case,
    status,
    date_of_instructions,
    court,
    district,
    lead_advocates,
    physical_file_location,
    target,
    subject_matter,
    notes,
    billing_status,
    payment_status
  ) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
  )
  RETURNING *;
`;

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost') ||
    !host.includes('.')
  ) {
    return true;
  }

  // RFC1918 private IPv4 ranges
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const match172 = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (match172) {
    const secondOctet = Number(match172[1]);
    if (secondOctet >= 16 && secondOctet <= 31) return true;
  }

  return false;
}

export function resolvePostgresSslForHost(hostname: string, sslModeParam?: string): false | { rejectUnauthorized: false } {
  const sslMode = String(sslModeParam || process.env.PGSSLMODE || '').trim().toLowerCase();
  if (sslMode === 'disable') {
    return false;
  }
  if (isPrivateOrLocalHostname(hostname)) {
    return false;
  }
  return { rejectUnauthorized: false };
}

export function resolvePostgresSslConfig(connectionString: string): false | { rejectUnauthorized: false } {
  const raw = String(connectionString || '').trim();
  if (!raw) return false;

  try {
    const parsed = new URL(raw);
    const sslMode = String(parsed.searchParams.get('sslmode') || '').toLowerCase();
    return resolvePostgresSslForHost(parsed.hostname, sslMode);
  } catch {
    const lower = raw.toLowerCase();
    if (
      lower.includes('sslmode=disable') ||
      lower.includes('@localhost') ||
      lower.includes('@127.0.0.1') ||
      lower.includes('.internal') ||
      lower.includes('.local')
    ) {
      return false;
    }
    return { rejectUnauthorized: false };
  }
}

function resolvePostgresConnectionMeta(): PostgresConnectionMeta | null {
  const connectionString = String(process.env.DATABASE_URL || '').trim();
  const envSslMode = String(process.env.PGSSLMODE || '').trim().toLowerCase();

  if (connectionString) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(connectionString);
    } catch {
      throw new Error('Invalid DATABASE_URL format. Expected a valid PostgreSQL connection URI.');
    }

    const parsedHost = String(parsedUrl.hostname || '').trim();
    if (!parsedHost || parsedHost.toLowerCase() === 'base') {
      throw new Error(
        `Invalid PostgreSQL hostname "${parsedHost || '(empty)'}" in DATABASE_URL. Configure a reachable PostgreSQL host.`
      );
    }

    const urlSslMode = String(parsedUrl.searchParams.get('sslmode') || '').trim().toLowerCase();
    const effectiveSslMode = urlSslMode || envSslMode;
    const parsedPort = Number(parsedUrl.port || process.env.PGPORT || 5432);
    const database = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/, '')) || process.env.PGDATABASE || undefined;
    const user = parsedUrl.username ? decodeURIComponent(parsedUrl.username) : process.env.PGUSER || undefined;
    const password = parsedUrl.password
      ? decodeURIComponent(parsedUrl.password)
      : process.env.PGPASSWORD !== undefined
      ? String(process.env.PGPASSWORD)
      : undefined;

    return {
      key: `url:${connectionString}:${process.env.PGPORT || ''}:${effectiveSslMode}`,
      host: parsedHost,
      port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 5432,
      database,
      user,
      password,
      ssl: resolvePostgresSslForHost(parsedHost, effectiveSslMode),
      sslModeExplicitDisable: effectiveSslMode === 'disable',
      sslModeExplicitRequire: ['require', 'verify-ca', 'verify-full'].includes(effectiveSslMode),
    };
  }

  const pgHost = String(process.env.PGHOST || '').trim();
  const pgDatabase = String(process.env.PGDATABASE || '').trim();
  const pgUser = String(process.env.PGUSER || '').trim();
  const pgPassword = process.env.PGPASSWORD !== undefined ? String(process.env.PGPASSWORD) : undefined;
  const pgPort = Number(process.env.PGPORT || 5432);

  if (pgHost || pgDatabase || pgUser) {
    if (!pgHost || pgHost.toLowerCase() === 'base') {
      throw new Error(
        `Invalid PGHOST "${pgHost || '(empty)'}". Configure DATABASE_URL or an explicit valid PGHOST.`
      );
    }

    return {
      key: `pg:${pgHost}:${pgPort}:${pgDatabase}:${pgUser}:${envSslMode}`,
      host: pgHost,
      port: Number.isFinite(pgPort) && pgPort > 0 ? pgPort : 5432,
      database: pgDatabase || undefined,
      user: pgUser || undefined,
      password: pgPassword,
      ssl: resolvePostgresSslForHost(pgHost, envSslMode),
      sslModeExplicitDisable: envSslMode === 'disable',
      sslModeExplicitRequire: ['require', 'verify-ca', 'verify-full'].includes(envSslMode),
    };
  }

  if (!warnedMissingDbUrl) {
    warnedMissingDbUrl = true;
    console.warn('[PostgreSQL] DATABASE_URL and PGHOST are not configured; using local JSON fallback for /api/cases.');
  }
  return null;
}

function createPoolFromMeta(meta: PostgresConnectionMeta): Pool {
  const pool = new Pool({
    host: meta.host,
    port: meta.port,
    database: meta.database,
    user: meta.user,
    password: meta.password,
    ssl: meta.ssl,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });

  pool.on('error', (err) => {
    console.error('[PostgreSQL Pool Error]', err?.message || 'Unexpected pool error');
  });

  return pool;
}

export function getPostgresPool(): Pool | null {
  const meta = resolvePostgresConnectionMeta();
  if (!meta) return null;

  if (cachedPool && cachedConnKey === meta.key) {
    return cachedPool;
  }

  if (cachedPool && cachedConnKey && !cachedConnKey.startsWith('fallback:')) {
    cachedPool.end().catch(() => {});
  }

  // If we already switched to the fallback IP for this configuration, keep using it
  const fallbackIp = String(process.env.DB_HOST_IP || DEFAULT_DB_HOST_IP).trim();
  const fallbackKey = `fallback:${fallbackIp}:${Number(process.env.PGPORT || meta.port || 5432)}:${meta.database || ''}:${meta.user || ''}`;
  if (cachedPool && cachedConnKey === fallbackKey) {
    return cachedPool;
  }

  cachedPool = createPoolFromMeta(meta);
  cachedConnKey = meta.key;
  cachedMeta = meta;
  return cachedPool;
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    if (err.message && err.message.trim()) return err.message;
    const agg = err as Error & { errors?: Array<{ message?: string; code?: string }> };
    if (Array.isArray(agg.errors) && agg.errors.length > 0) {
      const firstMsg = agg.errors.map((e) => e?.message).filter(Boolean).join('; ');
      if (firstMsg) return firstMsg;
    }
  }
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

function isDnsResolutionError(err: unknown): boolean {
  const code = String((err as any)?.code || '').toUpperCase();
  const msg = extractErrorMessage(err, '').toUpperCase();
  if (code === 'EAI_AGAIN' || code === 'ENOTFOUND') return true;
  if (msg.includes('EAI_AGAIN') || msg.includes('ENOTFOUND')) return true;
  const agg = (err as any)?.errors;
  if (Array.isArray(agg)) {
    return agg.some((inner) => isDnsResolutionError(inner));
  }
  return false;
}

async function withPostgresPool<T>(operation: (pool: Pool) => Promise<T>): Promise<{ configured: false } | { configured: true; result: T }> {
  const pool = getPostgresPool();
  if (!pool || !cachedMeta) {
    return { configured: false };
  }

  try {
    const result = await operation(pool);
    return { configured: true, result };
  } catch (err) {
    const failedHost = cachedMeta.host.toLowerCase();
    const errText = extractErrorMessage(err, '');
    const shouldRetryWithHostIp =
      isDnsResolutionError(err) &&
      (failedHost === UNRESOLVABLE_DOCKER_PG_HOST ||
        errText.toLowerCase().includes(UNRESOLVABLE_DOCKER_PG_HOST) ||
        Boolean(process.env.DB_HOST_IP));

    if (!shouldRetryWithHostIp) {
      throw err;
    }

    const fallbackHost = String(process.env.DB_HOST_IP || DEFAULT_DB_HOST_IP).trim();
    const fallbackPort = Number(process.env.PGPORT || cachedMeta.port || 5432);
    const resolvedFallbackPort = Number.isFinite(fallbackPort) && fallbackPort > 0 ? fallbackPort : 5432;

    if (!fallbackHost || fallbackHost.toLowerCase() === failedHost) {
      throw err;
    }

    console.warn(
      `[PostgreSQL] DNS lookup failed for "${cachedMeta.host}" (${errText}). Retrying via host IP ${fallbackHost}:${resolvedFallbackPort}...`
    );

    const fallbackSsl = cachedMeta.sslModeExplicitDisable
      ? false
      : resolvePostgresSslForHost(fallbackHost);
    const fallbackMeta: PostgresConnectionMeta = {
      ...cachedMeta,
      key: `fallback:${fallbackHost}:${resolvedFallbackPort}:${cachedMeta.database || ''}:${cachedMeta.user || ''}`,
      host: fallbackHost,
      port: resolvedFallbackPort,
      ssl: fallbackSsl,
    };

    const oldPool = cachedPool;
    let fallbackPool = createPoolFromMeta(fallbackMeta);
    cachedPool = fallbackPool;
    cachedConnKey = fallbackMeta.key;
    cachedMeta = fallbackMeta;
    if (oldPool && oldPool !== fallbackPool) {
      oldPool.end().catch(() => {});
    }

    try {
      const result = await operation(fallbackPool);
      return { configured: true, result };
    } catch (fallbackErr) {
      const fallbackErrMsg = extractErrorMessage(fallbackErr, '').toLowerCase();
      if (
        !fallbackMeta.sslModeExplicitRequire &&
        fallbackMeta.ssl !== false &&
        fallbackErrMsg.includes('does not support ssl connections')
      ) {
        console.warn('[PostgreSQL] Fallback host rejected SSL handshake; retrying with SSL disabled.');
        const noSslMeta: PostgresConnectionMeta = { ...fallbackMeta, ssl: false };
        const noSslPool = createPoolFromMeta(noSslMeta);
        fallbackPool.end().catch(() => {});
        cachedPool = noSslPool;
        cachedMeta = noSslMeta;
        const result = await operation(noSslPool);
        return { configured: true, result };
      }
      throw fallbackErr;
    }
  }
}

async function ensureCasesTable(pool: Pool): Promise<void> {
  await pool.query(CREATE_CASES_TABLE_SQL);
}

function normalizeLeadAdvocatesText(rawBody: Record<string, any>): string {
  const combined: string[] = [];
  const seen = new Set<string>();

  const pushName = (raw: unknown) => {
    if (!raw) return;
    if (Array.isArray(raw)) {
      raw.forEach((item) => pushName(item));
      return;
    }
    if (typeof raw === 'object') {
      const obj = raw as Record<string, unknown>;
      const name = obj.full_name ?? obj.fullName ?? obj.name ?? obj.label ?? obj.email;
      if (name) pushName(name);
      return;
    }
    const text = String(raw).trim();
    if (!text) return;
    text
      .split(/[,;\n/&]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((part) => {
        const key = part.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          combined.push(part);
        }
      });
  };

  pushName(rawBody.leadAdvocate ?? rawBody.lead_advocate);
  pushName(rawBody.persons_in_conduct ?? rawBody.personsInConduct);
  pushName(rawBody.person_in_conduct ?? rawBody.personInConduct);
  pushName(rawBody.lead_advocates ?? rawBody.leadAdvocates);
  pushName(rawBody.assistingAdvocates ?? rawBody.assisting_advocates);

  return combined.join(', ');
}

function hasAnyKey(obj: Record<string, any>, keys: string[]): boolean {
  return keys.some((k) => obj[k] !== undefined);
}

function mapBodyToCaseColumns(
  rawBody: Record<string, any>,
  resolveCanonicalBranch: CasesRouterDeps['resolveCanonicalBranch']
) {
  const rawBranchName =
    rawBody.assigned_branch ??
    rawBody.assignedBranch ??
    rawBody.branch_name ??
    rawBody.branchName ??
    rawBody.branch ??
    '';
  const rawBranchId = rawBody.branch_id ?? rawBody.branchId ?? '';
  const branchMeta = resolveCanonicalBranch(
    typeof rawBranchId === 'string' ? rawBranchId : '',
    typeof rawBranchName === 'string' ? rawBranchName : ''
  );

  const assigned_branch = String(rawBranchName || branchMeta.name || '').trim();
  const mk_case_no = String(
    rawBody.mk_case_no ??
      rawBody.mkCaseNo ??
      rawBody.case_number ??
      rawBody.caseNumber ??
      rawBody.suitNumber ??
      rawBody.suit_number ??
      ''
  ).trim();
  const suit_no = String(rawBody.suit_no ?? rawBody.suitNo ?? '').trim();
  const client_name = String(
    rawBody.client_name ?? rawBody.clientName ?? rawBody.client ?? ''
  ).trim();
  const case_title = String(
    rawBody.case_title ?? rawBody.caseTitle ?? rawBody.title ?? ''
  ).trim();
  const nature_of_case = String(
    rawBody.nature_of_case ??
      rawBody.natureOfCase ??
      rawBody.case_type ??
      rawBody.caseType ??
      rawBody.division ??
      'Civil'
  ).trim();
  const status = String(rawBody.status ?? 'Active').trim() || 'Active';
  const rawDate =
    rawBody.date_of_instructions ??
    rawBody.dateOfInstructions ??
    rawBody.filingDate ??
    rawBody.filing_date;
  const date_of_instructions =
    rawDate !== undefined && rawDate !== null && String(rawDate).trim() !== ''
      ? String(rawDate).trim()
      : null;
  const court = String(rawBody.court ?? 'High Court of Uganda').trim();
  const district = String(
    rawBody.district ?? rawBody.courtStation ?? rawBody.court_station ?? ''
  ).trim();
  const lead_advocates = normalizeLeadAdvocatesText(rawBody);
  const physical_file_location = String(
    rawBody.physical_file_location ??
      rawBody.physicalFileLocation ??
      rawBody.file_location ??
      rawBody.fileLocation ??
      ''
  ).trim();
  const target = String(rawBody.target ?? '').trim();
  const subject_matter = String(
    rawBody.subject_matter ??
      rawBody.subjectMatter ??
      rawBody.briefSummary ??
      rawBody.brief_summary ??
      ''
  ).trim();
  const notes = String(rawBody.notes ?? '').trim();
  const billing_status = String(rawBody.billing_status ?? rawBody.billingStatus ?? '').trim();
  const payment_status = String(rawBody.payment_status ?? rawBody.paymentStatus ?? '').trim();

  return {
    assigned_branch,
    mk_case_no,
    suit_no,
    client_name,
    case_title,
    nature_of_case,
    status,
    date_of_instructions,
    court,
    district,
    lead_advocates,
    physical_file_location,
    target,
    subject_matter,
    notes,
    billing_status,
    payment_status,
  };
}

function caseColumnsToInsertParams(cols: ReturnType<typeof mapBodyToCaseColumns>): any[] {
  return [
    cols.assigned_branch,
    cols.mk_case_no,
    cols.suit_no,
    cols.client_name,
    cols.case_title,
    cols.nature_of_case,
    cols.status,
    cols.date_of_instructions,
    cols.court,
    cols.district,
    cols.lead_advocates,
    cols.physical_file_location,
    cols.target,
    cols.subject_matter,
    cols.notes,
    cols.billing_status,
    cols.payment_status,
  ];
}

function buildPartialUpdateEntries(
  rawUpdates: Record<string, any>,
  resolveCanonicalBranch: CasesRouterDeps['resolveCanonicalBranch']
): Array<{ col: string; val: any }> {
  const mapped = mapBodyToCaseColumns(rawUpdates, resolveCanonicalBranch);
  const entries: Array<{ col: string; val: any }> = [];

  if (hasAnyKey(rawUpdates, ['assigned_branch', 'assignedBranch', 'branch_name', 'branchName', 'branch', 'branch_id', 'branchId'])) {
    entries.push({ col: 'assigned_branch', val: mapped.assigned_branch });
  }
  if (hasAnyKey(rawUpdates, ['mk_case_no', 'mkCaseNo', 'case_number', 'caseNumber', 'suitNumber', 'suit_number'])) {
    entries.push({ col: 'mk_case_no', val: mapped.mk_case_no });
  }
  if (hasAnyKey(rawUpdates, ['suit_no', 'suitNo'])) {
    entries.push({ col: 'suit_no', val: mapped.suit_no });
  }
  if (hasAnyKey(rawUpdates, ['client_name', 'clientName', 'client'])) {
    entries.push({ col: 'client_name', val: mapped.client_name });
  }
  if (hasAnyKey(rawUpdates, ['case_title', 'caseTitle', 'title'])) {
    entries.push({ col: 'case_title', val: mapped.case_title });
  }
  if (hasAnyKey(rawUpdates, ['nature_of_case', 'natureOfCase', 'case_type', 'caseType', 'division'])) {
    entries.push({ col: 'nature_of_case', val: mapped.nature_of_case });
  }
  if (hasAnyKey(rawUpdates, ['status'])) {
    entries.push({ col: 'status', val: mapped.status });
  }
  if (hasAnyKey(rawUpdates, ['date_of_instructions', 'dateOfInstructions', 'filingDate', 'filing_date'])) {
    entries.push({ col: 'date_of_instructions', val: mapped.date_of_instructions });
  }
  if (hasAnyKey(rawUpdates, ['court'])) {
    entries.push({ col: 'court', val: mapped.court });
  }
  if (hasAnyKey(rawUpdates, ['district', 'courtStation', 'court_station'])) {
    entries.push({ col: 'district', val: mapped.district });
  }
  if (
    hasAnyKey(rawUpdates, [
      'lead_advocates',
      'leadAdvocates',
      'persons_in_conduct',
      'personsInConduct',
      'person_in_conduct',
      'personInConduct',
      'leadAdvocate',
      'lead_advocate',
      'assistingAdvocates',
      'assisting_advocates',
    ])
  ) {
    entries.push({ col: 'lead_advocates', val: mapped.lead_advocates });
  }
  if (hasAnyKey(rawUpdates, ['physical_file_location', 'physicalFileLocation', 'file_location', 'fileLocation'])) {
    entries.push({ col: 'physical_file_location', val: mapped.physical_file_location });
  }
  if (hasAnyKey(rawUpdates, ['target'])) {
    entries.push({ col: 'target', val: mapped.target });
  }
  if (hasAnyKey(rawUpdates, ['subject_matter', 'subjectMatter', 'briefSummary', 'brief_summary'])) {
    entries.push({ col: 'subject_matter', val: mapped.subject_matter });
  }
  if (hasAnyKey(rawUpdates, ['notes'])) {
    entries.push({ col: 'notes', val: mapped.notes });
  }
  if (hasAnyKey(rawUpdates, ['billing_status', 'billingStatus'])) {
    entries.push({ col: 'billing_status', val: mapped.billing_status });
  }
  if (hasAnyKey(rawUpdates, ['payment_status', 'paymentStatus'])) {
    entries.push({ col: 'payment_status', val: mapped.payment_status });
  }

  return entries;
}

export function createCasesRouter(deps: CasesRouterDeps): Router {
  const router = express.Router();
  const {
    readDatabase,
    writeDatabase,
    resolveCanonicalBranch,
    resolveActor,
    resolveVerifiedActor,
    listPocketBaseCases,
    updatePocketBaseCase,
  } = deps;

  const getActor = (req: Request): CaseRequestActor | null => {
    try {
      return resolveActor ? resolveActor(req) : null;
    } catch {
      return null;
    }
  };

  const getVerifiedOrFallbackActor = async (req: Request): Promise<CaseRequestActor | null> => {
    if (resolveVerifiedActor) {
      try {
        const verified = await resolveVerifiedActor(req);
        if (verified && verified.hasActor) {
          return verified;
        }
      } catch {
        // fall back to synchronous actor resolution
      }
    }
    return getActor(req);
  };

  const mirrorUpsertToJson = (savedRow: any) => {
    try {
      const db = readDatabase();
      const list: any[] = Array.isArray(db.cases) ? db.cases : [];
      const idx = list.findIndex((c: any) => String(c?.id) === String(savedRow.id));
      if (idx >= 0) {
        list[idx] = { ...list[idx], ...savedRow };
      } else {
        list.unshift(savedRow);
      }
      db.cases = list;
      writeDatabase(db);
    } catch {
      // Non-fatal local JSON mirror error
    }
  };

  // GET /api/cases - List or filter cases from PostgreSQL
  router.get('/cases', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    const branchId = String(req.query.branchId || req.query.branch_id || '').trim();
    const hasReminder = String(req.query.hasReminder || '').toLowerCase() === 'true';

    try {
      const outcome = await withPostgresPool(async (pool) => {
        await ensureCasesTable(pool);

        const conditions: string[] = [];
        const params: any[] = [];

        if (q) {
          params.push(`%${q}%`);
          const p = `$${params.length}`;
          conditions.push(
            `(COALESCE(mk_case_no, '') ILIKE ${p} OR COALESCE(suit_no, '') ILIKE ${p} OR COALESCE(case_title, '') ILIKE ${p} OR COALESCE(client_name, '') ILIKE ${p} OR COALESCE(lead_advocates, '') ILIKE ${p} OR COALESCE(assigned_branch, '') ILIKE ${p} OR COALESCE(status, '') ILIKE ${p})`
          );
        }

        if (branchId && branchId !== 'all') {
          const branchName = resolveCanonicalBranch(branchId).name;
          params.push(branchName, branchId);
          conditions.push(`(assigned_branch = $${params.length - 1} OR assigned_branch = $${params.length})`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        const sql = `SELECT * FROM cases ${whereClause} ORDER BY created_at DESC;`;
        const result = await pool.query(sql, params);
        return hasReminder
          ? result.rows.filter((r: any) => Boolean(r?.reminder_at || r?.reminderAt))
          : result.rows;
      });

      if (outcome.configured) {
        return res.json({ success: true, data: outcome.result, source: 'postgresql' });
      }

      // Fallback when DATABASE_URL is not configured
      const db = readDatabase();
      let list: any[] = Array.isArray(db.cases) ? db.cases : [];
      let source: string = 'local_database';

      if (list.length === 0 && listPocketBaseCases) {
        try {
          const pbCases = await listPocketBaseCases(req);
          if (Array.isArray(pbCases) && pbCases.length > 0) {
            list = pbCases;
            source = 'pocketbase_proxy';
          }
        } catch {
          // keep local_database fallback
        }
      }

      if (q) {
        const lower = q.toLowerCase();
        list = list.filter((c: any) =>
          [
            c?.mk_case_no,
            c?.case_no,
            c?.case_number,
            c?.suit_number,
            c?.suitNumber,
            c?.suit_no,
            c?.file_code,
            c?.case_title,
            c?.title,
            c?.client_name,
            c?.client,
            c?.clientName,
            c?.lead_advocates,
            c?.lead_advocate,
            c?.leadAdvocate,
            c?.person_in_conduct,
            c?.assigned_branch,
            c?.branch_name,
            c?.branchName,
            c?.branch,
            c?.status,
          ].some((v) => String(v || '').toLowerCase().includes(lower))
        );
      }
      if (branchId && branchId !== 'all') {
        const canonicalTarget = resolveCanonicalBranch(branchId);
        list = list.filter((c: any) => {
          const caseBranch = resolveCanonicalBranch(
            c?.branch_id || c?.branchId,
            c?.assigned_branch || c?.branch_name || c?.branchName || c?.branch
          );
          return caseBranch.id === canonicalTarget.id || caseBranch.name === canonicalTarget.name;
        });
      }
      if (hasReminder) {
        list = list.filter((c: any) => Boolean(c?.reminder_at || c?.reminderAt));
      }
      return res.json({ success: true, data: list, source });
    } catch (err) {
      console.error(err);
      return res.status(500).json({
        success: false,
        error: extractErrorMessage(err, 'Failed to load cases from PostgreSQL database.'),
      });
    }
  });

  // GET /api/cases/:id - Fetch single case by id, mk_case_no, or suit_no
  router.get('/cases/:id', async (req: Request, res: Response) => {
    const idOrRef = String(req.params.id || '').trim();
    if (!idOrRef) {
      return res.status(400).json({ success: false, error: 'Case identifier is required.' });
    }

    try {
      const outcome = await withPostgresPool(async (pool) => {
        await ensureCasesTable(pool);
        const result = await pool.query(
          `SELECT * FROM cases WHERE id::text = $1 OR mk_case_no = $1 OR suit_no = $1 LIMIT 1;`,
          [idOrRef]
        );
        return result.rows;
      });

      if (outcome.configured) {
        if (outcome.result.length === 0) {
          return res.status(404).json({ success: false, error: 'Case not found.' });
        }
        return res.json({ success: true, data: outcome.result[0], source: 'postgresql' });
      }

      const db = readDatabase();
      const list: any[] = Array.isArray(db.cases) ? db.cases : [];
      const found = list.find(
        (c: any) =>
          String(c?.id || '') === idOrRef ||
          String(c?.mk_case_no || c?.case_number || '') === idOrRef ||
          String(c?.suit_no || c?.suit_number || c?.suitNumber || '') === idOrRef
      );
      if (!found) {
        return res.status(404).json({ success: false, error: 'Case not found.' });
      }
      return res.json({ success: true, data: found, source: 'local_database' });
    } catch (err) {
      console.error(err);
      return res.status(500).json({
        success: false,
        error: extractErrorMessage(err, 'Failed to fetch case details from PostgreSQL database.'),
      });
    }
  });

  // POST /api/cases - Ensure cases table exists, map camelCase/snake_case fields, and insert into PostgreSQL
  router.post('/cases', async (req: Request, res: Response) => {
    const actor = await getVerifiedOrFallbackActor(req);
    if (isManagingPartnerRequestActor(actor)) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Managing Partner cannot create new case records.',
      });
    }
    if (isFinanceAssistantRequestActor(actor)) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Finance Assistant accounts have read-only access to litigation cases.',
      });
    }

    try {
      const rawBody = { ...(req.body || {}) };
      delete rawBody._skipSupabaseSync;
      delete rawBody._userId;
      delete rawBody._userEmail;

      const cols = mapBodyToCaseColumns(rawBody, resolveCanonicalBranch);
      if (isKampalaCaseEditAdminRequestActor(actor) && !isKampalaBranchServer(cols)) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: Creating and updating cases is restricted to the Kampala branch.',
        });
      }

      const outcome = await withPostgresPool(async (pool) => {
        await pool.query(CREATE_CASES_TABLE_SQL);
        const result = await pool.query(INSERT_CASE_SQL, caseColumnsToInsertParams(cols));
        return result.rows[0];
      });

      if (outcome.configured) {
        const saved = outcome.result;
        mirrorUpsertToJson(saved);
        return res.status(201).json({ success: true, data: saved, source: 'postgresql' });
      }

      const fallbackRecord = {
        id: rawBody.id || `case-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ...cols,
        created_at: new Date().toISOString(),
      };
      mirrorUpsertToJson(fallbackRecord);
      return res.status(201).json({ success: true, data: fallbackRecord, source: 'local_database' });
    } catch (err) {
      console.error(err);
      return res.status(500).json({
        error: extractErrorMessage(err, 'Failed to save case to PostgreSQL database.'),
      });
    }
  });

  // POST /api/cases/batch - Transactional bulk insert into PostgreSQL
  router.post('/cases/batch', async (req: Request, res: Response) => {
    const actor = await getVerifiedOrFallbackActor(req);
    if (isManagingPartnerRequestActor(actor)) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Managing Partner cannot create or import case records.',
      });
    }
    if (isFinanceAssistantRequestActor(actor)) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Finance Assistant accounts cannot create or import case records.',
      });
    }

    const incoming = Array.isArray(req.body?.cases)
      ? req.body.cases
      : Array.isArray(req.body)
      ? req.body
      : [];

    if (incoming.length === 0) {
      return res.status(400).json({ success: false, error: 'Cases array is required.' });
    }

    const mappedRows = incoming.map((item: any) =>
      mapBodyToCaseColumns(item || {}, resolveCanonicalBranch)
    );
    if (
      isKampalaCaseEditAdminRequestActor(actor) &&
      mappedRows.some((row: any) => !isKampalaBranchServer(row))
    ) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Creating and importing cases is restricted to the Kampala branch.',
      });
    }

    try {
      const outcome = await withPostgresPool(async (pool) => {
        await ensureCasesTable(pool);
        const client = await pool.connect();
        const savedRows: any[] = [];
        try {
          await client.query('BEGIN');
          for (const cols of mappedRows) {
            const result = await client.query(INSERT_CASE_SQL, caseColumnsToInsertParams(cols));
            if (result.rows[0]) {
              savedRows.push(result.rows[0]);
            }
          }
          await client.query('COMMIT');
          return savedRows;
        } catch (txErr) {
          await client.query('ROLLBACK').catch(() => {});
          throw txErr;
        } finally {
          client.release();
        }
      });

      if (outcome.configured) {
        const savedRows = outcome.result;
        const db = readDatabase();
        const existing: any[] = Array.isArray(db.cases) ? db.cases : [];
        const byId = new Map<string, number>();
        existing.forEach((c: any, idx: number) => {
          if (c?.id !== undefined && c?.id !== null) byId.set(String(c.id), idx);
        });
        const newItems: any[] = [];
        savedRows.forEach((sr) => {
          const existingIdx = byId.get(String(sr.id));
          if (existingIdx !== undefined) {
            existing[existingIdx] = { ...existing[existingIdx], ...sr };
          } else {
            newItems.push(sr);
          }
        });
        db.cases = [...newItems, ...existing];
        writeDatabase(db);

        return res.json({ success: true, count: savedRows.length, data: savedRows, source: 'postgresql' });
      }

      const db = readDatabase();
      const existing: any[] = Array.isArray(db.cases) ? db.cases : [];
      const fallbackRows = mappedRows.map((cols: ReturnType<typeof mapBodyToCaseColumns>, idx: number) => ({
        id: `case-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        ...cols,
        created_at: new Date().toISOString(),
      }));
      db.cases = [...fallbackRows, ...existing];
      writeDatabase(db);
      return res.json({ success: true, count: fallbackRows.length, data: fallbackRows, source: 'local_database' });
    } catch (err) {
      console.error(err);
      return res.status(500).json({
        success: false,
        error: extractErrorMessage(err, 'Failed to batch save cases to PostgreSQL database.'),
      });
    }
  });

  // PUT /api/cases/:id - Parameterized update on mapped columns
  router.put('/cases/:id', async (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ success: false, error: 'Case id is required.' });
    }

    const rawUpdates = { ...(req.body || {}) };
    delete rawUpdates.id;

    const isMirrorOnly = Boolean(rawUpdates._mirrorOnly);
    const previousId = String(rawUpdates._previousId || '').trim();
    delete rawUpdates._mirrorOnly;
    delete rawUpdates._previousId;

    const actor = await getVerifiedOrFallbackActor(req);
    if (isFinanceAssistantRequestActor(actor)) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Finance Assistant accounts have read-only access to litigation cases.',
      });
    }
    const isMpActor = isManagingPartnerRequestActor(actor);
    const isNoteOnlyUpdate = isNoteOnlyCasePayload(rawUpdates);
    const isKampalaAdminActor = isKampalaCaseEditAdminRequestActor(actor);
    const enforceKampalaOnly = isKampalaAdminActor && !(isMpActor && isNoteOnlyUpdate);

    if (enforceKampalaOnly) {
      const hasExplicitUpdateBranch = Boolean(
        rawUpdates.assigned_branch ||
          rawUpdates.branch ||
          rawUpdates.branchName ||
          rawUpdates.branch_name ||
          rawUpdates.branchId ||
          rawUpdates.branch_id
      );
      if (hasExplicitUpdateBranch && !isKampalaBranchServer(rawUpdates)) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: Editing and updating cases is restricted to the Kampala branch.',
        });
      }
    }

    try {
      // Verified mirror-only write after a successful direct PocketBase update
      if (isMirrorOnly) {
        const verifiedActor = resolveVerifiedActor ? await resolveVerifiedActor(req) : null;
        if (!verifiedActor || !verifiedActor.hasActor) {
          return res.status(401).json({
            success: false,
            error: 'Authentication required to mirror case updates.',
          });
        }
        const db = readDatabase();
        const list: any[] = Array.isArray(db.cases) ? db.cases : [];
        const targetIdx = list.findIndex((c: any) => String(c?.id) === id);
        const mirrored = {
          ...(targetIdx >= 0 ? list[targetIdx] : {}),
          ...rawUpdates,
          id,
          updated_at: rawUpdates.updated || rawUpdates.updated_at || new Date().toISOString(),
        };
        const filtered =
          previousId && previousId !== id
            ? list.filter((c: any) => String(c?.id) !== previousId)
            : list;
        const nextIdx = filtered.findIndex((c: any) => String(c?.id) === id);
        if (nextIdx >= 0) {
          filtered[nextIdx] = mirrored;
        } else {
          filtered.unshift(mirrored);
        }
        db.cases = filtered;
        writeDatabase(db);
        return res.json({ success: true, data: mirrored, source: 'pocketbase_mirror' });
      }

      const outcome = await withPostgresPool(async (pool) => {
        await ensureCasesTable(pool);

        if (enforceKampalaOnly) {
          const existingCheck = await pool.query(`SELECT * FROM cases WHERE id::text = $1 LIMIT 1;`, [id]);
          if (existingCheck.rows.length > 0) {
            if (!isKampalaBranchServer(existingCheck.rows[0])) {
              return { __forbiddenKampalaOnly: true };
            }
          } else if (isMpActor) {
            return null;
          } else if (!isKampalaBranchServer(rawUpdates)) {
            return { __forbiddenKampalaOnly: true };
          }
        }

        const entries = buildPartialUpdateEntries(rawUpdates, resolveCanonicalBranch);

        if (entries.length > 0) {
          const setClauses = entries.map((entry, idx) => `"${entry.col}" = $${idx + 2}`);
          const params = [id, ...entries.map((e) => e.val)];
          const updateSql = `UPDATE cases SET ${setClauses.join(', ')} WHERE id::text = $1 RETURNING *;`;
          const result = await pool.query(updateSql, params);

          if (result.rows.length > 0) {
            return { ...rawUpdates, ...result.rows[0] };
          }
        } else {
          const existingRes = await pool.query(`SELECT * FROM cases WHERE id::text = $1 LIMIT 1;`, [id]);
          if (existingRes.rows.length > 0) {
            return { ...existingRes.rows[0], ...rawUpdates, id: existingRes.rows[0].id };
          }
        }

        if (isMpActor) {
          return null;
        }

        // If record did not exist in PostgreSQL yet, insert it
        const cols = mapBodyToCaseColumns(rawUpdates, resolveCanonicalBranch);
        const inserted = await pool.query(INSERT_CASE_SQL, caseColumnsToInsertParams(cols));
        return inserted.rows[0];
      });

      if (outcome.configured) {
        if ((outcome.result as any)?.__forbiddenKampalaOnly) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: Editing and updating cases is restricted to the Kampala branch.',
          });
        }
        if (!outcome.result) {
          return res.status(404).json({ success: false, error: 'Case not found.' });
        }
        const saved = outcome.result;
        mirrorUpsertToJson(saved);
        return res.json({ success: true, data: saved, source: 'postgresql' });
      }

      // Authoritative PocketBase case update (verifies user token, resolves exact PB ID,
      // aligns branch_id, enforces role/branch permissions, and mirrors to firm_database.json)
      if (updatePocketBaseCase) {
        const pbOutcome = await updatePocketBaseCase(req, id, rawUpdates);
        if (pbOutcome?.handled) {
          if (!pbOutcome.ok || !pbOutcome.data) {
            return res.status(pbOutcome.status || 400).json({
              success: false,
              error: pbOutcome.error || 'Failed to update case record.',
            });
          }
          const savedPb = pbOutcome.data;
          const savedId = String(savedPb.id || id);
          if (savedId !== id) {
            try {
              const db = readDatabase();
              const list: any[] = Array.isArray(db.cases) ? db.cases : [];
              db.cases = list.filter((c: any) => String(c?.id) !== id);
              writeDatabase(db);
            } catch {
              // ignore mirror cleanup error
            }
          }
          mirrorUpsertToJson(savedPb);
          return res.json({
            success: true,
            data: savedPb,
            source: pbOutcome.source || 'pocketbase',
          });
        }
      }

      const db = readDatabase();
      const list: any[] = Array.isArray(db.cases) ? db.cases : [];
      const idx = list.findIndex((c: any) => String(c.id) === id);
      if (enforceKampalaOnly) {
        if (idx >= 0) {
          if (!isKampalaBranchServer(list[idx])) {
            return res.status(403).json({
              success: false,
              error: 'Forbidden: Editing and updating cases is restricted to the Kampala branch.',
            });
          }
        } else if (isMpActor) {
          return res.status(404).json({ success: false, error: 'Case not found.' });
        } else if (!isKampalaBranchServer(rawUpdates)) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: Editing and updating cases is restricted to the Kampala branch.',
          });
        }
      }
      if (isMpActor && idx < 0) {
        return res.status(404).json({ success: false, error: 'Case not found.' });
      }
      const cols = mapBodyToCaseColumns(rawUpdates, resolveCanonicalBranch);
      const updatedRecord =
        idx >= 0
          ? { ...list[idx], ...rawUpdates, id, updated_at: new Date().toISOString() }
          : { id, ...cols, created_at: new Date().toISOString() };
      if (idx >= 0) {
        list[idx] = updatedRecord;
      } else {
        list.unshift(updatedRecord);
      }
      db.cases = list;
      writeDatabase(db);
      return res.json({ success: true, data: updatedRecord, source: 'local_database' });
    } catch (err) {
      console.error(err);
      return res.status(500).json({
        success: false,
        error: extractErrorMessage(err, 'Failed to update case record.'),
      });
    }
  });

  // DELETE /api/cases/:id - Delete a case by id
  router.delete('/cases/:id', async (req: Request, res: Response) => {
    const actor = await getVerifiedOrFallbackActor(req);
    if (isManagingPartnerRequestActor(actor)) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Managing Partner cannot delete case records.',
      });
    }
    if (isFinanceAssistantRequestActor(actor)) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Finance Assistant accounts cannot delete case records.',
      });
    }

    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ success: false, error: 'Case id is required.' });
    }

    const enforceKampalaDelete = isKampalaCaseEditAdminRequestActor(actor);

    try {
      const outcome = await withPostgresPool(async (pool) => {
        await ensureCasesTable(pool);
        if (enforceKampalaDelete) {
          const checkRes = await pool.query(`SELECT * FROM cases WHERE id::text = $1 LIMIT 1;`, [id]);
          if (checkRes.rows.length > 0 && !isKampalaBranchServer(checkRes.rows[0])) {
            return { __forbiddenKampalaOnly: true };
          }
        }
        await pool.query(`DELETE FROM cases WHERE id::text = $1;`, [id]);
        return { deleted: true };
      });

      if (outcome.configured && (outcome.result as any)?.__forbiddenKampalaOnly) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: Deleting cases is restricted to the Kampala branch.',
        });
      }

      const db = readDatabase();
      const targetLocal = (db.cases || []).find((c: any) => String(c.id) === id);
      if (enforceKampalaDelete && targetLocal && !isKampalaBranchServer(targetLocal)) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: Deleting cases is restricted to the Kampala branch.',
        });
      }
      db.cases = (db.cases || []).filter((c: any) => String(c.id) !== id);
      writeDatabase(db);
      return res.json({
        success: true,
        deletedId: id,
        source: outcome.configured ? 'postgresql' : 'local_database',
      });
    } catch (err) {
      console.error(err);
      return res.status(500).json({
        success: false,
        error: extractErrorMessage(err, 'Failed to delete case from PostgreSQL database.'),
      });
    }
  });

  return router;
}
