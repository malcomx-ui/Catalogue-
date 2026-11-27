import express from 'express';
import type { Request, Response, Router } from 'express';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';

export interface CanonicalBranch {
  id: string;
  name: string;
}

export interface CasesRouterDeps {
  readDatabase: () => any;
  writeDatabase: (data: any) => boolean;
  resolveCanonicalBranch: (branchId?: string, branchName?: string) => CanonicalBranch;
}

let cachedPool: Pool | null = null;
let cachedConnString: string | null = null;
let ensureTablePromise: Promise<void> | null = null;
let warnedMissingDbUrl = false;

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

export function resolvePostgresSslConfig(connectionString: string): false | { rejectUnauthorized: false } {
  const raw = String(connectionString || '').trim();
  if (!raw) return false;

  try {
    const parsed = new URL(raw);
    const sslMode = String(parsed.searchParams.get('sslmode') || '').toLowerCase();
    if (sslMode === 'disable') {
      return false;
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return false;
    }
    return { rejectUnauthorized: false };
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

export function getPostgresPool(): Pool | null {
  const connectionString = String(process.env.DATABASE_URL || '').trim();
  if (!connectionString) {
    if (!warnedMissingDbUrl) {
      warnedMissingDbUrl = true;
      console.warn('[PostgreSQL] DATABASE_URL is not configured; using local JSON fallback for /api/cases.');
    }
    return null;
  }

  if (cachedPool && cachedConnString === connectionString) {
    return cachedPool;
  }

  const ssl = resolvePostgresSslConfig(connectionString);
  cachedPool = new Pool({
    connectionString,
    ssl,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });
  cachedConnString = connectionString;
  ensureTablePromise = null;

  cachedPool.on('error', (err) => {
    console.error('[PostgreSQL Pool Error]', err?.message || 'Unexpected pool error');
  });

  return cachedPool;
}

async function ensureCasesTable(pool: Pool): Promise<void> {
  if (!ensureTablePromise) {
    ensureTablePromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS cases (
          id TEXT PRIMARY KEY,
          case_number TEXT NOT NULL DEFAULT '',
          suit_number TEXT NOT NULL DEFAULT '',
          suit_no TEXT NOT NULL DEFAULT '',
          firm_ref_number TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          client_name TEXT NOT NULL DEFAULT '',
          client TEXT NOT NULL DEFAULT '',
          court TEXT NOT NULL DEFAULT 'High Court of Uganda',
          division TEXT NOT NULL DEFAULT 'High Court (Civil Division)',
          presiding_judge TEXT NOT NULL DEFAULT '',
          court_station TEXT NOT NULL DEFAULT '',
          district TEXT NOT NULL DEFAULT '',
          stage TEXT NOT NULL DEFAULT 'Pleadings & Defense',
          priority TEXT NOT NULL DEFAULT 'Standard',
          branch_id TEXT NOT NULL DEFAULT 'kla-hq',
          branch_name TEXT NOT NULL DEFAULT 'Kampala Central (Head Office)',
          branch TEXT NOT NULL DEFAULT 'Kampala Central (Head Office)',
          lead_advocate TEXT NOT NULL DEFAULT '',
          person_in_conduct TEXT NOT NULL DEFAULT '',
          persons_in_conduct JSONB NOT NULL DEFAULT '[]'::jsonb,
          assisting_advocates JSONB NOT NULL DEFAULT '[]'::jsonb,
          parties JSONB NOT NULL DEFAULT '[]'::jsonb,
          opposing_firm TEXT NOT NULL DEFAULT '',
          opposing_counsel TEXT NOT NULL DEFAULT '',
          claim_value_ugx NUMERIC NOT NULL DEFAULT 0,
          claim_value_usd NUMERIC NOT NULL DEFAULT 0,
          filing_date TEXT,
          date_of_instructions TEXT,
          hearing_date TEXT,
          next_hearing_date TEXT,
          next_hearing_purpose TEXT NOT NULL DEFAULT '',
          next_hearing_judge TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'Active',
          year_of_closure INTEGER,
          case_type TEXT NOT NULL DEFAULT 'Civil',
          billing_status TEXT NOT NULL DEFAULT '',
          payment_status TEXT NOT NULL DEFAULT '',
          brief_summary TEXT NOT NULL DEFAULT '',
          subject_matter TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          target TEXT NOT NULL DEFAULT '',
          verdict TEXT NOT NULL DEFAULT '',
          file_location TEXT NOT NULL DEFAULT 'Central Registry Safe',
          documents_count INTEGER NOT NULL DEFAULT 0,
          progressive_notes JSONB NOT NULL DEFAULT '[]'::jsonb,
          file_movement_history JSONB NOT NULL DEFAULT '[]'::jsonb,
          transfer_history JSONB NOT NULL DEFAULT '[]'::jsonb,
          reminder_at TIMESTAMPTZ,
          view_category TEXT,
          color_tag TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      // Idempotently ensure optional columns exist on pre-existing cases tables
      await pool.query(`
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS suit_no TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS firm_ref_number TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS client TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS district TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'Kampala Central (Head Office)';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS person_in_conduct TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS persons_in_conduct JSONB NOT NULL DEFAULT '[]'::jsonb;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS claim_value_usd NUMERIC NOT NULL DEFAULT 0;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS date_of_instructions TEXT;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS hearing_date TEXT;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS next_hearing_judge TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS year_of_closure INTEGER;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS case_type TEXT NOT NULL DEFAULT 'Civil';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS billing_status TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS subject_matter TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS target TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS verdict TEXT NOT NULL DEFAULT '';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS file_location TEXT NOT NULL DEFAULT 'Central Registry Safe';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS documents_count INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS progressive_notes JSONB NOT NULL DEFAULT '[]'::jsonb;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS file_movement_history JSONB NOT NULL DEFAULT '[]'::jsonb;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS transfer_history JSONB NOT NULL DEFAULT '[]'::jsonb;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS reminder_at TIMESTAMPTZ;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS view_category TEXT;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS color_tag TEXT;
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_cases_created_at ON cases (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_cases_branch_id ON cases (branch_id);
        CREATE INDEX IF NOT EXISTS idx_cases_case_number ON cases (case_number);
        CREATE INDEX IF NOT EXISTS idx_cases_suit_number ON cases (suit_number);
      `);
    })().catch((err) => {
      ensureTablePromise = null;
      throw err;
    });
  }
  await ensureTablePromise;
}

function normalizeDateText(val: any): string | null {
  if (val === undefined || val === null || val === '') return null;
  const s = String(val).trim();
  return s || null;
}

function normalizeIsoTimestamp(val: any): string | null {
  if (val === undefined || val === null || val === '') return null;
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function normalizeIntOrNull(val: any): number | null {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function normalizeJsonArray(val: any): any[] {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return val.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
    }
  }
  return [];
}

function normalizePersonsList(val: any, leadFallback?: any, assistingFallback?: any): string[] {
  const primary = normalizeJsonArray(val).map((p) => String(p || '').trim()).filter(Boolean);
  if (primary.length > 0) return primary;
  const combined: string[] = [];
  if (leadFallback && String(leadFallback).trim()) {
    combined.push(...String(leadFallback).split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean));
  }
  if (Array.isArray(assistingFallback)) {
    assistingFallback.forEach((a) => {
      const clean = String(a || '').trim();
      if (clean && !combined.includes(clean)) combined.push(clean);
    });
  }
  return combined;
}

function buildDbRowFromBody(rawBody: Record<string, any>, resolveCanonicalBranch: CasesRouterDeps['resolveCanonicalBranch'], forceId?: string) {
  const nowIso = new Date().toISOString();
  const id = String(forceId || rawBody.id || '').trim() || randomUUID();
  const branchMeta = resolveCanonicalBranch(
    rawBody.branchId || rawBody.branch_id,
    rawBody.branchName || rawBody.branch_name || rawBody.branch
  );

  const rawCaseNo = String(rawBody.case_number || rawBody.suitNumber || rawBody.suit_number || '').trim();
  const clientVal = String(rawBody.clientName || rawBody.client || rawBody.client_name || '').trim();
  const summaryVal = String(rawBody.subject_matter || rawBody.briefSummary || rawBody.brief_summary || '').trim();
  const districtVal = String(rawBody.district || rawBody.courtStation || rawBody.court_station || '').trim();
  const instDate = normalizeDateText(rawBody.date_of_instructions || rawBody.filingDate || rawBody.filing_date) || nowIso.slice(0, 10);
  const hearDate = normalizeDateText(rawBody.hearing_date || rawBody.nextHearingDate || rawBody.next_hearing_date);

  const personsArr = normalizePersonsList(
    rawBody.persons_in_conduct ?? rawBody.person_in_conduct,
    rawBody.leadAdvocate ?? rawBody.lead_advocate,
    rawBody.assistingAdvocates ?? rawBody.assisting_advocates
  );
  const leadAdvocate = String(rawBody.leadAdvocate || rawBody.lead_advocate || personsArr[0] || '').trim();
  const assistingArr = Array.isArray(rawBody.assistingAdvocates)
    ? rawBody.assistingAdvocates
    : Array.isArray(rawBody.assisting_advocates)
    ? rawBody.assisting_advocates
    : personsArr.slice(1);
  const personInConduct = String(
    rawBody.person_in_conduct || (personsArr.length ? personsArr.join(', ') : leadAdvocate)
  ).trim();

  const progressiveNotes = normalizeJsonArray(rawBody.progressiveNotes ?? rawBody.progressive_notes);
  const fileMovementHistory = normalizeJsonArray(rawBody.fileMovementHistory ?? rawBody.file_movement_history);
  const transferHistory = normalizeJsonArray(rawBody.transferHistory ?? rawBody.transfer_history);
  const parties = normalizeJsonArray(rawBody.parties);

  return {
    id,
    case_number: rawCaseNo,
    suit_number: rawCaseNo,
    suit_no: String(rawBody.suit_no || '').trim(),
    firm_ref_number: String(rawBody.firmRefNumber || rawBody.firm_ref_number || '').trim(),
    title: String(rawBody.title || rawBody.case_title || '').trim(),
    client_name: clientVal,
    client: clientVal,
    court: String(rawBody.court || 'High Court of Uganda').trim(),
    division: String(
      rawBody.division || (rawBody.case_type ? `${rawBody.case_type} Division` : 'High Court (Civil Division)')
    ).trim(),
    presiding_judge: String(rawBody.presidingJudge || rawBody.presiding_judge || '').trim(),
    court_station: String(rawBody.courtStation || rawBody.court_station || districtVal).trim(),
    district: districtVal,
    stage: String(rawBody.stage || 'Pleadings & Defense').trim(),
    priority: String(rawBody.priority || 'Standard').trim(),
    branch_id: branchMeta.id,
    branch_name: branchMeta.name,
    branch: branchMeta.name,
    lead_advocate: leadAdvocate,
    person_in_conduct: personInConduct,
    persons_in_conduct: personsArr,
    assisting_advocates: assistingArr,
    parties,
    opposing_firm: String(rawBody.opposingFirm || rawBody.opposing_firm || '').trim(),
    opposing_counsel: String(rawBody.opposingCounsel || rawBody.opposing_counsel || '').trim(),
    claim_value_ugx: Number(rawBody.claimValueUGX ?? rawBody.claim_value_ugx) || 0,
    claim_value_usd: Number(rawBody.claimValueUSD ?? rawBody.claim_value_usd) || 0,
    filing_date: instDate,
    date_of_instructions: instDate,
    hearing_date: hearDate,
    next_hearing_date: hearDate,
    next_hearing_purpose: String(rawBody.nextHearingPurpose || rawBody.next_hearing_purpose || '').trim(),
    next_hearing_judge: String(rawBody.nextHearingJudge || rawBody.next_hearing_judge || '').trim(),
    status: String(rawBody.status || 'Active').trim(),
    year_of_closure: normalizeIntOrNull(rawBody.year_of_closure),
    case_type: String(rawBody.case_type || 'Civil').trim(),
    billing_status: String(rawBody.billing_status || '').trim(),
    payment_status: String(rawBody.payment_status || '').trim(),
    brief_summary: summaryVal,
    subject_matter: summaryVal,
    notes: String(rawBody.notes || '').trim(),
    target: String(rawBody.target || '').trim(),
    verdict: String(rawBody.verdict || '').trim(),
    file_location: String(rawBody.file_location || rawBody.fileLocation || 'Central Registry Safe').trim(),
    documents_count: normalizeIntOrNull(rawBody.documentsCount ?? rawBody.documents_count) ?? 0,
    progressive_notes: progressiveNotes,
    file_movement_history: fileMovementHistory,
    transfer_history: transferHistory,
    reminder_at: normalizeIsoTimestamp(rawBody.reminder_at ?? rawBody.reminderAt),
    view_category: rawBody.view_category ?? rawBody.viewCategory ?? null,
    color_tag: rawBody.color_tag ?? rawBody.colorTag ?? null,
    created_at: normalizeIsoTimestamp(rawBody.created_at) || nowIso,
    updated_at: nowIso,
  };
}

const UPSERT_CASE_SQL = `
  INSERT INTO cases (
    id, case_number, suit_number, suit_no, firm_ref_number, title,
    client_name, client, court, division, presiding_judge, court_station, district,
    stage, priority, branch_id, branch_name, branch,
    lead_advocate, person_in_conduct, persons_in_conduct, assisting_advocates, parties,
    opposing_firm, opposing_counsel, claim_value_ugx, claim_value_usd,
    filing_date, date_of_instructions, hearing_date, next_hearing_date,
    next_hearing_purpose, next_hearing_judge, status, year_of_closure, case_type,
    billing_status, payment_status, brief_summary, subject_matter, notes, target, verdict,
    file_location, documents_count, progressive_notes, file_movement_history, transfer_history,
    reminder_at, view_category, color_tag, created_at, updated_at
  ) VALUES (
    $1, $2, $3, $4, $5, $6,
    $7, $8, $9, $10, $11, $12, $13,
    $14, $15, $16, $17, $18,
    $19, $20, $21::jsonb, $22::jsonb, $23::jsonb,
    $24, $25, $26, $27,
    $28, $29, $30, $31,
    $32, $33, $34, $35, $36,
    $37, $38, $39, $40, $41, $42, $43,
    $44, $45, $46::jsonb, $47::jsonb, $48::jsonb,
    $49, $50, $51, $52, $53
  )
  ON CONFLICT (id) DO UPDATE SET
    case_number = EXCLUDED.case_number,
    suit_number = EXCLUDED.suit_number,
    suit_no = EXCLUDED.suit_no,
    firm_ref_number = EXCLUDED.firm_ref_number,
    title = EXCLUDED.title,
    client_name = EXCLUDED.client_name,
    client = EXCLUDED.client,
    court = EXCLUDED.court,
    division = EXCLUDED.division,
    presiding_judge = EXCLUDED.presiding_judge,
    court_station = EXCLUDED.court_station,
    district = EXCLUDED.district,
    stage = EXCLUDED.stage,
    priority = EXCLUDED.priority,
    branch_id = EXCLUDED.branch_id,
    branch_name = EXCLUDED.branch_name,
    branch = EXCLUDED.branch,
    lead_advocate = EXCLUDED.lead_advocate,
    person_in_conduct = EXCLUDED.person_in_conduct,
    persons_in_conduct = EXCLUDED.persons_in_conduct,
    assisting_advocates = EXCLUDED.assisting_advocates,
    parties = EXCLUDED.parties,
    opposing_firm = EXCLUDED.opposing_firm,
    opposing_counsel = EXCLUDED.opposing_counsel,
    claim_value_ugx = EXCLUDED.claim_value_ugx,
    claim_value_usd = EXCLUDED.claim_value_usd,
    filing_date = EXCLUDED.filing_date,
    date_of_instructions = EXCLUDED.date_of_instructions,
    hearing_date = EXCLUDED.hearing_date,
    next_hearing_date = EXCLUDED.next_hearing_date,
    next_hearing_purpose = EXCLUDED.next_hearing_purpose,
    next_hearing_judge = EXCLUDED.next_hearing_judge,
    status = EXCLUDED.status,
    year_of_closure = EXCLUDED.year_of_closure,
    case_type = EXCLUDED.case_type,
    billing_status = EXCLUDED.billing_status,
    payment_status = EXCLUDED.payment_status,
    brief_summary = EXCLUDED.brief_summary,
    subject_matter = EXCLUDED.subject_matter,
    notes = EXCLUDED.notes,
    target = EXCLUDED.target,
    verdict = EXCLUDED.verdict,
    file_location = EXCLUDED.file_location,
    documents_count = EXCLUDED.documents_count,
    progressive_notes = EXCLUDED.progressive_notes,
    file_movement_history = EXCLUDED.file_movement_history,
    transfer_history = EXCLUDED.transfer_history,
    reminder_at = COALESCE(EXCLUDED.reminder_at, cases.reminder_at),
    view_category = COALESCE(EXCLUDED.view_category, cases.view_category),
    color_tag = COALESCE(EXCLUDED.color_tag, cases.color_tag),
    updated_at = EXCLUDED.updated_at
  RETURNING *;
`;

function rowToParams(row: ReturnType<typeof buildDbRowFromBody>): any[] {
  return [
    row.id,
    row.case_number,
    row.suit_number,
    row.suit_no,
    row.firm_ref_number,
    row.title,
    row.client_name,
    row.client,
    row.court,
    row.division,
    row.presiding_judge,
    row.court_station,
    row.district,
    row.stage,
    row.priority,
    row.branch_id,
    row.branch_name,
    row.branch,
    row.lead_advocate,
    row.person_in_conduct,
    JSON.stringify(row.persons_in_conduct),
    JSON.stringify(row.assisting_advocates),
    JSON.stringify(row.parties),
    row.opposing_firm,
    row.opposing_counsel,
    row.claim_value_ugx,
    row.claim_value_usd,
    row.filing_date,
    row.date_of_instructions,
    row.hearing_date,
    row.next_hearing_date,
    row.next_hearing_purpose,
    row.next_hearing_judge,
    row.status,
    row.year_of_closure,
    row.case_type,
    row.billing_status,
    row.payment_status,
    row.brief_summary,
    row.subject_matter,
    row.notes,
    row.target,
    row.verdict,
    row.file_location,
    row.documents_count,
    JSON.stringify(row.progressive_notes),
    JSON.stringify(row.file_movement_history),
    JSON.stringify(row.transfer_history),
    row.reminder_at,
    row.view_category,
    row.color_tag,
    row.created_at,
    row.updated_at,
  ];
}

function buildPartialUpdateEntries(
  rawUpdates: Record<string, any>,
  resolveCanonicalBranch: CasesRouterDeps['resolveCanonicalBranch']
): Array<{ col: string; val: any; isJson?: boolean }> {
  const entries: Array<{ col: string; val: any; isJson?: boolean }> = [];
  const push = (col: string, val: any, isJson = false) => {
    const existingIdx = entries.findIndex((e) => e.col === col);
    if (existingIdx >= 0) {
      entries[existingIdx] = { col, val, isJson };
    } else {
      entries.push({ col, val, isJson });
    }
  };

  if (rawUpdates.case_number !== undefined || rawUpdates.suitNumber !== undefined || rawUpdates.suit_number !== undefined) {
    const val = String(rawUpdates.case_number ?? rawUpdates.suitNumber ?? rawUpdates.suit_number ?? '').trim();
    push('case_number', val);
    push('suit_number', val);
  }
  if (rawUpdates.suit_no !== undefined) {
    push('suit_no', String(rawUpdates.suit_no || '').trim());
  }
  if (rawUpdates.firmRefNumber !== undefined || rawUpdates.firm_ref_number !== undefined) {
    push('firm_ref_number', String(rawUpdates.firmRefNumber ?? rawUpdates.firm_ref_number ?? '').trim());
  }
  if (rawUpdates.title !== undefined || rawUpdates.case_title !== undefined) {
    push('title', String(rawUpdates.title ?? rawUpdates.case_title ?? '').trim());
  }
  if (rawUpdates.clientName !== undefined || rawUpdates.client !== undefined || rawUpdates.client_name !== undefined) {
    const clientVal = String(rawUpdates.clientName ?? rawUpdates.client ?? rawUpdates.client_name ?? '').trim();
    push('client_name', clientVal);
    push('client', clientVal);
  }
  if (rawUpdates.court !== undefined) {
    push('court', String(rawUpdates.court || '').trim());
  }
  if (rawUpdates.division !== undefined || rawUpdates.case_type !== undefined) {
    if (rawUpdates.division !== undefined) {
      push('division', String(rawUpdates.division || '').trim());
    }
    if (rawUpdates.case_type !== undefined) {
      push('case_type', String(rawUpdates.case_type || '').trim());
    }
  }
  if (rawUpdates.presidingJudge !== undefined || rawUpdates.presiding_judge !== undefined) {
    push('presiding_judge', String(rawUpdates.presidingJudge ?? rawUpdates.presiding_judge ?? '').trim());
  }
  if (rawUpdates.courtStation !== undefined || rawUpdates.court_station !== undefined || rawUpdates.district !== undefined) {
    const dist = String(rawUpdates.district ?? rawUpdates.courtStation ?? rawUpdates.court_station ?? '').trim();
    const station = String(rawUpdates.courtStation ?? rawUpdates.court_station ?? dist).trim();
    push('court_station', station);
    push('district', dist);
  }
  if (rawUpdates.stage !== undefined) {
    push('stage', String(rawUpdates.stage || '').trim());
  }
  if (rawUpdates.priority !== undefined) {
    push('priority', String(rawUpdates.priority || '').trim());
  }
  if (
    rawUpdates.branchId !== undefined ||
    rawUpdates.branch_id !== undefined ||
    rawUpdates.branchName !== undefined ||
    rawUpdates.branch_name !== undefined ||
    rawUpdates.branch !== undefined
  ) {
    const meta = resolveCanonicalBranch(
      rawUpdates.branchId ?? rawUpdates.branch_id,
      rawUpdates.branchName ?? rawUpdates.branch_name ?? rawUpdates.branch
    );
    push('branch_id', meta.id);
    push('branch_name', meta.name);
    push('branch', meta.name);
  }
  if (
    rawUpdates.leadAdvocate !== undefined ||
    rawUpdates.lead_advocate !== undefined ||
    rawUpdates.person_in_conduct !== undefined ||
    rawUpdates.persons_in_conduct !== undefined ||
    rawUpdates.assistingAdvocates !== undefined ||
    rawUpdates.assisting_advocates !== undefined
  ) {
    const personsArr = normalizePersonsList(
      rawUpdates.persons_in_conduct ?? rawUpdates.person_in_conduct,
      rawUpdates.leadAdvocate ?? rawUpdates.lead_advocate,
      rawUpdates.assistingAdvocates ?? rawUpdates.assisting_advocates
    );
    const leadVal = String(rawUpdates.leadAdvocate ?? rawUpdates.lead_advocate ?? personsArr[0] ?? '').trim();
    if (rawUpdates.leadAdvocate !== undefined || rawUpdates.lead_advocate !== undefined || personsArr.length > 0) {
      push('lead_advocate', leadVal);
    }
    if (rawUpdates.person_in_conduct !== undefined || personsArr.length > 0) {
      push('person_in_conduct', String(rawUpdates.person_in_conduct ?? personsArr.join(', ') ?? leadVal).trim());
    }
    if (rawUpdates.persons_in_conduct !== undefined) {
      push('persons_in_conduct', JSON.stringify(personsArr), true);
    }
    if (rawUpdates.assistingAdvocates !== undefined || rawUpdates.assisting_advocates !== undefined) {
      push(
        'assisting_advocates',
        JSON.stringify(normalizeJsonArray(rawUpdates.assistingAdvocates ?? rawUpdates.assisting_advocates)),
        true
      );
    }
  }
  if (rawUpdates.parties !== undefined) {
    push('parties', JSON.stringify(normalizeJsonArray(rawUpdates.parties)), true);
  }
  if (rawUpdates.opposingFirm !== undefined || rawUpdates.opposing_firm !== undefined) {
    push('opposing_firm', String(rawUpdates.opposingFirm ?? rawUpdates.opposing_firm ?? '').trim());
  }
  if (rawUpdates.opposingCounsel !== undefined || rawUpdates.opposing_counsel !== undefined) {
    push('opposing_counsel', String(rawUpdates.opposingCounsel ?? rawUpdates.opposing_counsel ?? '').trim());
  }
  if (rawUpdates.claimValueUGX !== undefined || rawUpdates.claim_value_ugx !== undefined) {
    push('claim_value_ugx', Number(rawUpdates.claimValueUGX ?? rawUpdates.claim_value_ugx) || 0);
  }
  if (rawUpdates.claimValueUSD !== undefined || rawUpdates.claim_value_usd !== undefined) {
    push('claim_value_usd', Number(rawUpdates.claimValueUSD ?? rawUpdates.claim_value_usd) || 0);
  }
  if (rawUpdates.filingDate !== undefined || rawUpdates.filing_date !== undefined || rawUpdates.date_of_instructions !== undefined) {
    const fd = normalizeDateText(rawUpdates.date_of_instructions ?? rawUpdates.filingDate ?? rawUpdates.filing_date);
    push('filing_date', fd);
    push('date_of_instructions', fd);
  }
  if (rawUpdates.hearing_date !== undefined || rawUpdates.nextHearingDate !== undefined || rawUpdates.next_hearing_date !== undefined) {
    const hd = normalizeDateText(rawUpdates.hearing_date ?? rawUpdates.nextHearingDate ?? rawUpdates.next_hearing_date);
    push('hearing_date', hd);
    push('next_hearing_date', hd);
  }
  if (rawUpdates.nextHearingPurpose !== undefined || rawUpdates.next_hearing_purpose !== undefined) {
    push('next_hearing_purpose', String(rawUpdates.nextHearingPurpose ?? rawUpdates.next_hearing_purpose ?? '').trim());
  }
  if (rawUpdates.nextHearingJudge !== undefined || rawUpdates.next_hearing_judge !== undefined) {
    push('next_hearing_judge', String(rawUpdates.nextHearingJudge ?? rawUpdates.next_hearing_judge ?? '').trim());
  }
  if (rawUpdates.status !== undefined) {
    push('status', String(rawUpdates.status || 'Active').trim());
  }
  if (rawUpdates.year_of_closure !== undefined) {
    push('year_of_closure', normalizeIntOrNull(rawUpdates.year_of_closure));
  }
  if (rawUpdates.billing_status !== undefined) {
    push('billing_status', String(rawUpdates.billing_status || '').trim());
  }
  if (rawUpdates.payment_status !== undefined) {
    push('payment_status', String(rawUpdates.payment_status || '').trim());
  }
  if (rawUpdates.briefSummary !== undefined || rawUpdates.brief_summary !== undefined || rawUpdates.subject_matter !== undefined) {
    const summaryVal = String(rawUpdates.subject_matter ?? rawUpdates.briefSummary ?? rawUpdates.brief_summary ?? '').trim();
    push('brief_summary', summaryVal);
    push('subject_matter', summaryVal);
  }
  if (rawUpdates.notes !== undefined) {
    push('notes', String(rawUpdates.notes || '').trim());
  }
  if (rawUpdates.target !== undefined) {
    push('target', String(rawUpdates.target || '').trim());
  }
  if (rawUpdates.verdict !== undefined) {
    push('verdict', String(rawUpdates.verdict || '').trim());
  }
  if (rawUpdates.file_location !== undefined || rawUpdates.fileLocation !== undefined) {
    push('file_location', String(rawUpdates.file_location ?? rawUpdates.fileLocation ?? '').trim());
  }
  if (rawUpdates.documentsCount !== undefined || rawUpdates.documents_count !== undefined) {
    push('documents_count', normalizeIntOrNull(rawUpdates.documentsCount ?? rawUpdates.documents_count) ?? 0);
  }
  if (rawUpdates.progressiveNotes !== undefined || rawUpdates.progressive_notes !== undefined) {
    push('progressive_notes', JSON.stringify(normalizeJsonArray(rawUpdates.progressiveNotes ?? rawUpdates.progressive_notes)), true);
  }
  if (rawUpdates.fileMovementHistory !== undefined || rawUpdates.file_movement_history !== undefined) {
    push('file_movement_history', JSON.stringify(normalizeJsonArray(rawUpdates.fileMovementHistory ?? rawUpdates.file_movement_history)), true);
  }
  if (rawUpdates.transferHistory !== undefined || rawUpdates.transfer_history !== undefined) {
    push('transfer_history', JSON.stringify(normalizeJsonArray(rawUpdates.transferHistory ?? rawUpdates.transfer_history)), true);
  }
  if (rawUpdates.reminder_at !== undefined || rawUpdates.reminderAt !== undefined) {
    push('reminder_at', normalizeIsoTimestamp(rawUpdates.reminder_at ?? rawUpdates.reminderAt));
  }
  if (rawUpdates.view_category !== undefined || rawUpdates.viewCategory !== undefined) {
    push('view_category', rawUpdates.view_category ?? rawUpdates.viewCategory ?? null);
  }
  if (rawUpdates.color_tag !== undefined || rawUpdates.colorTag !== undefined) {
    push('color_tag', rawUpdates.color_tag ?? rawUpdates.colorTag ?? null);
  }

  push('updated_at', new Date().toISOString());
  return entries;
}

export function createCasesRouter(deps: CasesRouterDeps): Router {
  const router = express.Router();
  const { readDatabase, writeDatabase, resolveCanonicalBranch } = deps;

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
      const pool = getPostgresPool();
      if (pool) {
        await ensureCasesTable(pool);

        const conditions: string[] = [];
        const params: any[] = [];

        if (q) {
          params.push(`%${q}%`);
          const p = `$${params.length}`;
          conditions.push(
            `(case_number ILIKE ${p} OR suit_number ILIKE ${p} OR suit_no ILIKE ${p} OR title ILIKE ${p} OR client_name ILIKE ${p} OR client ILIKE ${p} OR lead_advocate ILIKE ${p} OR person_in_conduct ILIKE ${p} OR branch_name ILIKE ${p} OR status ILIKE ${p})`
          );
        }

        if (branchId && branchId !== 'all') {
          params.push(branchId);
          conditions.push(`branch_id = $${params.length}`);
        }

        if (hasReminder) {
          conditions.push(`reminder_at IS NOT NULL`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        const sql = `SELECT * FROM cases ${whereClause} ORDER BY created_at DESC;`;
        const result = await pool.query(sql, params);
        return res.json({ success: true, data: result.rows, source: 'postgresql' });
      }

      // Fallback when DATABASE_URL is not configured
      const db = readDatabase();
      let list: any[] = Array.isArray(db.cases) ? db.cases : [];
      if (q) {
        const lower = q.toLowerCase();
        list = list.filter((c: any) =>
          [
            c?.case_number,
            c?.suit_number,
            c?.suitNumber,
            c?.suit_no,
            c?.title,
            c?.client_name,
            c?.client,
            c?.clientName,
            c?.lead_advocate,
            c?.leadAdvocate,
            c?.person_in_conduct,
            c?.branch_name,
            c?.branchName,
            c?.status,
          ].some((v) => String(v || '').toLowerCase().includes(lower))
        );
      }
      if (branchId && branchId !== 'all') {
        list = list.filter((c: any) => String(c?.branch_id || c?.branchId || '') === branchId);
      }
      if (hasReminder) {
        list = list.filter((c: any) => Boolean(c?.reminder_at || c?.reminderAt));
      }
      return res.json({ success: true, data: list, source: 'local_database' });
    } catch (err: any) {
      console.error('[PostgreSQL GET /api/cases Error]', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to load cases from PostgreSQL database.' });
    }
  });

  // GET /api/cases/:id - Fetch single case by id, case_number, or suit_number
  router.get('/cases/:id', async (req: Request, res: Response) => {
    const idOrRef = String(req.params.id || '').trim();
    if (!idOrRef) {
      return res.status(400).json({ success: false, error: 'Case identifier is required.' });
    }

    try {
      const pool = getPostgresPool();
      if (pool) {
        await ensureCasesTable(pool);
        const result = await pool.query(
          `SELECT * FROM cases WHERE id = $1 OR case_number = $1 OR suit_number = $1 LIMIT 1;`,
          [idOrRef]
        );
        if (result.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Case not found.' });
        }
        return res.json({ success: true, data: result.rows[0], source: 'postgresql' });
      }

      const db = readDatabase();
      const list: any[] = Array.isArray(db.cases) ? db.cases : [];
      const found = list.find(
        (c: any) =>
          String(c?.id || '') === idOrRef ||
          String(c?.case_number || '') === idOrRef ||
          String(c?.suit_number || c?.suitNumber || '') === idOrRef
      );
      if (!found) {
        return res.status(404).json({ success: false, error: 'Case not found.' });
      }
      return res.json({ success: true, data: found, source: 'local_database' });
    } catch (err: any) {
      console.error('[PostgreSQL GET /api/cases/:id Error]', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to fetch case details from PostgreSQL database.' });
    }
  });

  // POST /api/cases - Create or upsert a case in PostgreSQL
  router.post('/cases', async (req: Request, res: Response) => {
    try {
      const rawBody = { ...(req.body || {}) };
      delete rawBody._skipSupabaseSync;
      delete rawBody._userId;
      delete rawBody._userEmail;

      const row = buildDbRowFromBody(rawBody, resolveCanonicalBranch);

      const pool = getPostgresPool();
      if (pool) {
        await ensureCasesTable(pool);
        const result = await pool.query(UPSERT_CASE_SQL, rowToParams(row));
        const saved = result.rows[0] || row;
        mirrorUpsertToJson(saved);
        return res.status(201).json({ success: true, data: saved, source: 'postgresql' });
      }

      mirrorUpsertToJson(row);
      return res.status(201).json({ success: true, data: row, source: 'local_database' });
    } catch (err: any) {
      console.error('[PostgreSQL POST /api/cases Error]', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to save case to PostgreSQL database.' });
    }
  });

  // POST /api/cases/batch - Transactional bulk upsert into PostgreSQL
  router.post('/cases/batch', async (req: Request, res: Response) => {
    const incoming = Array.isArray(req.body?.cases)
      ? req.body.cases
      : Array.isArray(req.body)
      ? req.body
      : [];

    if (incoming.length === 0) {
      return res.status(400).json({ success: false, error: 'Cases array is required.' });
    }

    const rows: Array<ReturnType<typeof buildDbRowFromBody>> = incoming.map((item: any) =>
      buildDbRowFromBody(item || {}, resolveCanonicalBranch)
    );

    try {
      const pool = getPostgresPool();
      if (pool) {
        await ensureCasesTable(pool);
        const client = await pool.connect();
        const savedRows: any[] = [];
        try {
          await client.query('BEGIN');
          for (const row of rows) {
            const result = await client.query(UPSERT_CASE_SQL, rowToParams(row));
            if (result.rows[0]) {
              savedRows.push(result.rows[0]);
            }
          }
          await client.query('COMMIT');
        } catch (txErr) {
          await client.query('ROLLBACK').catch(() => {});
          throw txErr;
        } finally {
          client.release();
        }

        const db = readDatabase();
        const existing: any[] = Array.isArray(db.cases) ? db.cases : [];
        const byId = new Map<string, number>();
        existing.forEach((c: any, idx: number) => {
          if (c?.id) byId.set(String(c.id), idx);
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
      const byId = new Map<string, number>();
      existing.forEach((c: any, idx: number) => {
        if (c?.id) byId.set(String(c.id), idx);
      });
      const newItems: any[] = [];
      rows.forEach((r) => {
        const existingIdx = byId.get(String(r.id));
        if (existingIdx !== undefined) {
          existing[existingIdx] = { ...existing[existingIdx], ...r };
        } else {
          newItems.push(r);
        }
      });
      db.cases = [...newItems, ...existing];
      writeDatabase(db);
      return res.json({ success: true, count: rows.length, data: rows, source: 'local_database' });
    } catch (err: any) {
      console.error('[PostgreSQL POST /api/cases/batch Error]', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to batch save cases to PostgreSQL database.' });
    }
  });

  // PUT /api/cases/:id - Partial or full parameterized update
  router.put('/cases/:id', async (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ success: false, error: 'Case id is required.' });
    }

    const rawUpdates = { ...(req.body || {}) };
    delete rawUpdates.id;

    try {
      const pool = getPostgresPool();
      if (pool) {
        await ensureCasesTable(pool);
        const entries = buildPartialUpdateEntries(rawUpdates, resolveCanonicalBranch);
        const setClauses = entries.map(
          (entry, idx) => `"${entry.col}" = $${idx + 2}${entry.isJson ? '::jsonb' : ''}`
        );
        const params = [id, ...entries.map((e) => e.val)];
        const updateSql = `UPDATE cases SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *;`;
        const result = await pool.query(updateSql, params);

        if (result.rows.length > 0) {
          const saved = result.rows[0];
          mirrorUpsertToJson(saved);
          return res.json({ success: true, data: saved, source: 'postgresql' });
        }

        // If record did not exist in Postgres yet (e.g. migrating from local JSON), upsert safely
        const fullRow = buildDbRowFromBody(rawUpdates, resolveCanonicalBranch, id);
        const inserted = await pool.query(UPSERT_CASE_SQL, rowToParams(fullRow));
        const saved = inserted.rows[0] || fullRow;
        mirrorUpsertToJson(saved);
        return res.json({ success: true, data: saved, source: 'postgresql' });
      }

      const db = readDatabase();
      const list: any[] = Array.isArray(db.cases) ? db.cases : [];
      const idx = list.findIndex((c: any) => String(c.id) === id);
      const updatedRecord =
        idx >= 0
          ? { ...list[idx], ...rawUpdates, id, updated_at: new Date().toISOString() }
          : buildDbRowFromBody(rawUpdates, resolveCanonicalBranch, id);
      if (idx >= 0) {
        list[idx] = updatedRecord;
      } else {
        list.unshift(updatedRecord);
      }
      db.cases = list;
      writeDatabase(db);
      return res.json({ success: true, data: updatedRecord, source: 'local_database' });
    } catch (err: any) {
      console.error('[PostgreSQL PUT /api/cases/:id Error]', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to update case in PostgreSQL database.' });
    }
  });

  // DELETE /api/cases/:id - Delete a case by id
  router.delete('/cases/:id', async (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ success: false, error: 'Case id is required.' });
    }

    try {
      const pool = getPostgresPool();
      if (pool) {
        await ensureCasesTable(pool);
        await pool.query(`DELETE FROM cases WHERE id = $1;`, [id]);
      }

      const db = readDatabase();
      db.cases = (db.cases || []).filter((c: any) => String(c.id) !== id);
      writeDatabase(db);
      return res.json({ success: true, deletedId: id, source: pool ? 'postgresql' : 'local_database' });
    } catch (err: any) {
      console.error('[PostgreSQL DELETE /api/cases/:id Error]', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to delete case from PostgreSQL database.' });
    }
  });

  return router;
}
