import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { CaseItem, CaseStage, CASE_TYPES, CASE_STATUSES, CASE_CLOSURE_REASONS, UGANDA_DISTRICTS, FileMovementRecord, ProgressiveNote, resolveRoleDisplayTitle } from '../../types';
import {
  X,
  Calendar,
  Building2,
  Briefcase,
  FileText,
  Clock,
  ArrowRightLeft,
  Upload,
  Download,
  Gavel,
  DollarSign,
  Edit3,
  Save,
  CheckCircle2,
  FolderOpen,
  Scale,
  User,
  Users,
  MapPin,
  History,
  Plus,
  Send,
  MessageSquare,
  Search,
  Filter,
  Copy,
  Check,
  Tag,
  ArrowRight,
  StickyNote,
  ShieldCheck,
  FileCheck,
  FileClock,
  Trash2,
  Loader2,
} from 'lucide-react';
import { PersonsInConductField } from './PersonsInConductField';
import { UgxCurrencyIcon } from '../common/UgxCurrencyIcon';
import { StatusBadge } from '../common/StatusBadge';
import {
  extractCaseAdvocateIds,
  extractCaseAdvocateNames,
} from '../../utils/staffCaseMatching';
import {
  supabase,
  PocketBaseService,
  mapRowToCase,
  parseCaseMetadata,
  resolveBranchId,
  canUserModifyCase,
  canUserAddCaseNote,
  getEffectiveUser,
  isUserAdmin,
  isManagingPartnerUser,
  isFinanceAssistant,
  isKampalaCaseEditAdminUser,
  isKampalaBranch,
} from '../../lib/supabase';
import { resolveCaseBranchForSave, DEFAULT_HQ_BRANCH_NAME } from '../../services/caseService';
import { showCleanMessage } from '../../utils/notification';

export interface CaseEditFormState {
  title: string;
  case_number: string;
  suit_no: string;
  client: string;
  branch: string;
  case_type: string;
  status: string;
  closure_reason: string;
  date_of_instructions: string;
  hearing_date: string;
  court: string;
  district: string;
  person_in_conduct: string;
  person_in_conduct_id: string | null;
  file_location: string;
  target: string;
  subject_matter: string;
  notes: string;
  year_of_closure: string;
  billing_status: string;
  payment_status: string;
  verdict: string;
  persons_in_conduct: string[];
  person_in_conduct_ids: (string | null)[];
}

export const EMPTY_CASE_EDIT_FORM: CaseEditFormState = {
  title: '',
  case_number: '',
  suit_no: '',
  client: '',
  branch: '',
  case_type: 'Civil',
  status: 'Active',
  closure_reason: '',
  date_of_instructions: '',
  hearing_date: '',
  court: '',
  district: '',
  person_in_conduct: '',
  person_in_conduct_id: null,
  file_location: '',
  target: '',
  subject_matter: '',
  notes: '',
  year_of_closure: '',
  billing_status: '',
  payment_status: '',
  verdict: '',
  persons_in_conduct: [],
  person_in_conduct_ids: [],
};

function normalizeDateInputValue(raw: any): string {
  if (!raw) return '';
  const s = String(raw).trim();
  if (!s || s === 'undefined' || s === 'null') return '';
  const match = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/);
  if (match?.[1]) return match[1];
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString().split('T')[0];
  }
  return '';
}

export function normalizeCaseStatusForForm(raw?: string | null): string {
  const rawStatus = String(raw || 'Active').trim();
  if (!rawStatus) return 'Active';
  const statusLower = rawStatus.toLowerCase();
  if (statusLower === 'archived') return 'Archived';
  if (statusLower === 'closed') return 'Closed';
  if (statusLower.includes('execution')) return 'At Execution';
  if (statusLower === 'mention') return 'Mention';
  if (statusLower.includes('ruling') || statusLower.includes('judgment')) return 'Pending Ruling / Judgment';
  if (statusLower === 'pending') return 'Pending';
  if (statusLower === 'instructions') return 'Instructions';
  if (statusLower === 'adjourned') return 'Adjourned';
  if (statusLower === 'dormant' || statusLower === 'inactive') return 'Dormant';
  if (statusLower === 'active') return 'Active';
  return rawStatus.charAt(0).toUpperCase() + rawStatus.slice(1);
}

function normalizeClosureReasonForForm(raw?: string | null): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  const lower = cleaned.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (lower === 'closed by judgement' || lower === 'closed by judgment') {
    return 'Closed by Judgement';
  }
  if (lower === 'closed by client') {
    return 'Closed by Client';
  }
  return cleaned;
}

function firstNonEmptyStr(...candidates: any[]): string {
  for (const val of candidates) {
    if (val !== undefined && val !== null) {
      const str = String(val).trim();
      if (str !== '' && str !== 'undefined' && str !== 'null') {
        return String(val);
      }
    }
  }
  return '';
}

export function buildEditFormFromCase(caseObj: any): CaseEditFormState {
  if (!caseObj) return { ...EMPTY_CASE_EDIT_FORM };

  const meta = parseCaseMetadata(caseObj.metadata);
  const mergedSource = { ...meta, ...caseObj, metadata: meta };

  const extractedPersons = extractCaseAdvocateNames(mergedSource);
  const initialPersons: string[] = extractedPersons.length > 0 ? extractedPersons : [''];

  const rawPersonIdsSource = Array.isArray(caseObj.person_in_conduct_ids) && caseObj.person_in_conduct_ids.length > 0
    ? caseObj.person_in_conduct_ids
    : Array.isArray(meta.person_in_conduct_ids)
    ? meta.person_in_conduct_ids
    : extractCaseAdvocateIds(mergedSource);

  const rawPersonIds: (string | null)[] = Array.isArray(rawPersonIdsSource)
    ? rawPersonIdsSource.map((id: any) => (id ? String(id).trim() : null))
    : [];
  const primaryPersonId =
    String(
      caseObj.person_in_conduct_id ||
        caseObj.employee_id ||
        caseObj.lead_advocate_id ||
        meta.person_in_conduct_id ||
        meta.employee_id ||
        meta.lead_advocate_id ||
        rawPersonIds[0] ||
        ''
    ).trim() || null;
  const initialPersonIds: (string | null)[] = initialPersons.map((_, idx) => {
    if (rawPersonIds[idx]) return rawPersonIds[idx];
    if (idx === 0) return primaryPersonId;
    return null;
  });

  const rawInstructions = firstNonEmptyStr(
    caseObj.date_of_instructions,
    caseObj.filing_date,
    caseObj.filingDate,
    meta.date_of_instructions,
    meta.filing_date
  );
  const rawHearing = firstNonEmptyStr(
    caseObj.hearing_date,
    caseObj.next_hearing_date,
    caseObj.nextHearingDate,
    meta.hearing_date,
    meta.next_hearing_date
  );

  const rawYoc =
    caseObj.year_of_closure ??
    caseObj.yearOfClosure ??
    meta.year_of_closure ??
    (caseObj.closed_date ? String(caseObj.closed_date).slice(0, 4) : null);

  const normalizedYoc =
    rawYoc != null && String(rawYoc).trim() !== '' ? String(rawYoc).trim() : '';
  const rawNormalizedStatus = normalizeCaseStatusForForm(caseObj.status || meta.status);
  const normalizedStatus = normalizedYoc ? 'Closed' : rawNormalizedStatus;
  const rawClosureReason = firstNonEmptyStr(
    caseObj.closure_reason,
    caseObj.closureReason,
    meta.closure_reason,
    meta.closureReason
  );

  return {
    title: firstNonEmptyStr(caseObj.title, caseObj.case_title, meta.title, meta.case_title),
    case_number: firstNonEmptyStr(
      caseObj.case_number,
      caseObj.case_no,
      caseObj.mk_case_no,
      caseObj.suit_number,
      caseObj.suitNumber,
      caseObj.file_no,
      meta.case_number,
      meta.mk_case_no,
      meta.case_no
    ),
    suit_no: firstNonEmptyStr(
      caseObj.suit_no,
      caseObj.file_code,
      meta.suit_no,
      meta.file_code
    ),
    client: firstNonEmptyStr(
      caseObj.client_name,
      caseObj.clientName,
      caseObj.client,
      meta.client_name,
      meta.client
    ),
    branch: firstNonEmptyStr(
      caseObj.branch_name,
      caseObj.branchName,
      caseObj.assigned_branch,
      caseObj.branch,
      meta.branch_name,
      meta.branch
    ),
    case_type:
      firstNonEmptyStr(
        caseObj.case_type,
        caseObj.nature_of_case,
        meta.case_type,
        meta.nature_of_case,
        caseObj.division
      ) || 'Civil',
    status: normalizedStatus,
    closure_reason:
      normalizedStatus === 'Closed' || Boolean(normalizedYoc)
        ? normalizeClosureReasonForForm(rawClosureReason)
        : '',
    date_of_instructions: normalizeDateInputValue(rawInstructions),
    hearing_date: normalizeDateInputValue(rawHearing),
    court: firstNonEmptyStr(caseObj.court, meta.court) || 'High Court of Uganda',
    district: firstNonEmptyStr(
      caseObj.district,
      caseObj.court_station,
      caseObj.courtStation,
      meta.district,
      meta.court_station
    ),
    person_in_conduct: firstNonEmptyStr(
      caseObj.person_in_conduct,
      extractedPersons.join(', '),
      caseObj.leadAdvocate,
      caseObj.lead_advocate,
      meta.person_in_conduct
    ),
    person_in_conduct_id: primaryPersonId,
    persons_in_conduct: initialPersons,
    person_in_conduct_ids: initialPersonIds,
    file_location: firstNonEmptyStr(
      caseObj.file_location,
      caseObj.physical_file_location,
      caseObj.fileLocation,
      meta.file_location,
      meta.physical_file_location
    ),
    target: firstNonEmptyStr(caseObj.target, meta.target),
    subject_matter: firstNonEmptyStr(
      caseObj.subject_matter,
      caseObj.brief_summary,
      caseObj.briefSummary,
      meta.subject_matter,
      meta.brief_summary
    ),
    notes: firstNonEmptyStr(caseObj.notes, meta.notes),
    year_of_closure: normalizedYoc,
    billing_status: firstNonEmptyStr(
      caseObj.billing_status,
      caseObj.billingStatus,
      meta.billing_status
    ),
    payment_status: firstNonEmptyStr(
      caseObj.payment_status,
      caseObj.paymentStatus,
      meta.payment_status
    ),
    verdict: firstNonEmptyStr(caseObj.verdict, meta.verdict),
  };
}

export const CaseDetailModal: React.FC = () => {
  const {
    selectedCase: rawSelectedCase,
    setSelectedCase,
    updateCase,
    deleteCase,
    updateCaseStage,
    transferCaseToBranch,
    branches,
    documents,
    hearings,
    addHearing,
    addDocument,
    currentUser,
    userPermissions,
    addFileMovement,
    addProgressiveNote,
    systemSettings,
  } = useApp();

  const intake = systemSettings?.intakeFields || {};
  const getField = (id: string, fallbackLabel: string) => {
    const cfg = intake[id];
    return {
      label: cfg?.label || fallbackLabel,
      isMandatory: cfg?.requirement === 'mandatory',
      isHidden: cfg?.requirement === 'hidden',
    };
  };

  const [activeTab, setActiveTab] = useState<'overview' | 'notes' | 'movement' | 'hearings' | 'documents' | 'transfer'>('overview');
  const [isEditing, setIsEditing] = useState(false);
  const [isTransferring, setIsTransferring] = useState(false);
  const [targetBranchId, setTargetBranchId] = useState('');
  const [transferReason, setTransferReason] = useState('');

  // Delete & Edit submission state (declared unconditionally at top level)
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmDeletePending, setConfirmDeletePending] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [isSubmittingTrail, setIsSubmittingTrail] = useState(false);

  // Live Supabase detail record & loading state
  const [fetchedRecord, setFetchedRecord] = useState<any>(null);
  const [isLoadingRecord, setIsLoadingRecord] = useState(false);

  // Physical file movement recording state
  const [isRecordingMovement, setIsRecordingMovement] = useState(false);
  const [fromLoc, setFromLoc] = useState('');
  const [toLoc, setToLoc] = useState('');
  const [movementReason, setMovementReason] = useState('');
  const [movedBy, setMovedBy] = useState(currentUser?.name || '');
  const [receivedBy, setReceivedBy] = useState('');
  const [movementStatus, setMovementStatus] = useState<FileMovementRecord['status']>('At Registry');

  // Continuous progressive notes state
  const [isAddingNote, setIsAddingNote] = useState(false);
  const [noteContent, setNoteContent] = useState('');
  const [noteCategory, setNoteCategory] = useState<ProgressiveNote['category']>('Court Milestone');
  const [selectedNoteFilter, setSelectedNoteFilter] = useState<string>('all');
  const [noteSearch, setNoteSearch] = useState('');
  const [copiedNoteId, setCopiedNoteId] = useState<string | null>(null);

  // Quick note composer in overview
  const [quickNoteContent, setQuickNoteContent] = useState('');
  const [quickNoteCategory, setQuickNoteCategory] = useState<ProgressiveNote['category']>('General');

  // Edit form state (strictly isolated per active case ID)
  const [editForm, setEditForm] = useState<CaseEditFormState>(() =>
    buildEditFormFromCase(rawSelectedCase)
  );
  const lastCaseIdRef = useRef<string | null>(rawSelectedCase?.id ? String(rawSelectedCase.id) : null);

  // Schedule hearing state
  const [isSchedulingHearing, setIsSchedulingHearing] = useState(false);
  const [newHearingDate, setNewHearingDate] = useState('');
  const [newHearingTime, setNewHearingTime] = useState('09:30 AM');
  const [newHearingPurpose, setNewHearingPurpose] = useState('');
  const [newHearingJudge, setNewHearingJudge] = useState('');

  // Upload document state
  const [isUploadingDoc, setIsUploadingDoc] = useState(false);
  const [docTitle, setDocTitle] = useState('');
  const [docType, setDocType] = useState<any>('Affidavit');
  const [docSummary, setDocSummary] = useState('');

  // Fetch fresh case from PocketBase (with /api/cases fallback) on mount / rawSelectedCase change
  useEffect(() => {
    const nextCaseId = rawSelectedCase?.id ? String(rawSelectedCase.id) : null;
    if (lastCaseIdRef.current !== nextCaseId) {
      lastCaseIdRef.current = nextCaseId;
      setFetchedRecord(null);
      setIsEditing(false);
      setIsSavingEdit(false);
      setEditError(null);
      setConfirmDeletePending(false);
      setActiveTab('overview');
      setIsTransferring(false);
      setTransferReason('');
      setIsRecordingMovement(false);
      setIsAddingNote(false);
      setIsSchedulingHearing(false);
      setIsUploadingDoc(false);
      setEditForm(buildEditFormFromCase(rawSelectedCase));
    }

    if (!rawSelectedCase) {
      setFetchedRecord(null);
      return;
    }

    let isMounted = true;
    const caseId = String(rawSelectedCase.id || '');
    const fileNo = rawSelectedCase.case_number || rawSelectedCase.suitNumber || (rawSelectedCase as any).file_no;

    async function fetchCaseDetail() {
      setIsLoadingRecord(true);
      try {
        let fetchedCase: any = null;
        if (caseId) {
          fetchedCase = await PocketBaseService.fetchCaseById(caseId);
        }
        if (!fetchedCase && fileNo) {
          const res = await fetch(`/api/cases/${encodeURIComponent(String(fileNo))}`, { cache: 'no-store' });
          if (res.ok) {
            const json = await res.json().catch(() => null);
            if (json?.success && json.data) {
              fetchedCase = mapRowToCase(json.data);
            }
          }
        }
        if (fetchedCase && isMounted && (!caseId || !fetchedCase.id || String(fetchedCase.id) === caseId)) {
          setFetchedRecord(fetchedCase);
        }
      } catch (err) {
        console.warn('Error fetching case detail:', err);
      } finally {
        if (isMounted) setIsLoadingRecord(false);
      }
    }

    fetchCaseDetail();
    return () => { isMounted = false; };
  }, [rawSelectedCase?.id, rawSelectedCase?.case_number, rawSelectedCase?.suitNumber]);

  // Combined active case record: only merge matching-ID fetchedRecord and prefer fresher timestamp without resurrecting cleared fields
  const activeCase: any = rawSelectedCase
    ? (() => {
        const matchingFetched =
          fetchedRecord && String(fetchedRecord.id || '') === String(rawSelectedCase.id || '')
            ? fetchedRecord
            : null;
        const rawAdvocates = extractCaseAdvocateNames(rawSelectedCase);
        const fetchedAdvocates = matchingFetched ? extractCaseAdvocateNames(matchingFetched) : [];
        const rawUpdatedMs = rawSelectedCase.lastUpdated ? Date.parse(rawSelectedCase.lastUpdated) : 0;
        const fetchedUpdatedMs = matchingFetched?.lastUpdated ? Date.parse(matchingFetched.lastUpdated) : 0;
        const rawIsStrictlyNewer = Boolean(rawUpdatedMs && fetchedUpdatedMs && rawUpdatedMs > fetchedUpdatedMs);
        const fetchedIsStrictlyNewer = Boolean(fetchedUpdatedMs && rawUpdatedMs && fetchedUpdatedMs > rawUpdatedMs);

        const primaryRec: any = fetchedIsStrictlyNewer && matchingFetched ? matchingFetched : rawSelectedCase;
        const secondaryRec: any = fetchedIsStrictlyNewer ? rawSelectedCase : (matchingFetched || {});
        const primaryMeta = parseCaseMetadata(primaryRec?.metadata);
        const secondaryMeta = parseCaseMetadata(secondaryRec?.metadata);
        const primaryIsStrictlyNewer = rawIsStrictlyNewer || fetchedIsStrictlyNewer;

        const pickField = (...keys: string[]): string => {
          // 1. Check for non-empty string on primaryRec and its metadata across all alias keys
          for (const k of keys) {
            const val = primaryRec?.[k] ?? primaryMeta?.[k];
            if (val !== undefined && val !== null && String(val).trim() !== '') {
              return String(val);
            }
          }
          // 2. If primaryRec is strictly newer (e.g. user just cleared a field on save) and explicitly defines one of the keys as empty string, respect the cleared empty string
          if (primaryIsStrictlyNewer) {
            for (const k of keys) {
              if (primaryRec && (primaryRec[k] === '' || primaryMeta[k] === '')) {
                return '';
              }
            }
          }
          // 3. Check for non-empty string on secondaryRec (e.g. freshly fetched PocketBase record) and its metadata
          for (const k of keys) {
            const val = secondaryRec?.[k] ?? secondaryMeta?.[k];
            if (val !== undefined && val !== null && String(val).trim() !== '') {
              return String(val);
            }
          }
          return '';
        };

        const resolvedAdvocates: string[] = rawIsStrictlyNewer
          ? rawAdvocates
          : fetchedIsStrictlyNewer
          ? fetchedAdvocates
          : rawAdvocates.length > 1 || fetchedAdvocates.length <= rawAdvocates.length
          ? rawAdvocates
          : (() => {
              const merged = [...rawAdvocates];
              const seen = new Set(merged.map((n) => n.toLowerCase()));
              fetchedAdvocates.forEach((name) => {
                const key = name.toLowerCase();
                if (!seen.has(key)) {
                  seen.add(key);
                  merged.push(name);
                }
              });
              return merged;
            })();

        const rawIds = extractCaseAdvocateIds(rawSelectedCase);
        const fetchedIds = matchingFetched ? extractCaseAdvocateIds(matchingFetched) : [];
        const resolvedAdvocateIds = rawIsStrictlyNewer
          ? rawIds
          : fetchedIsStrictlyNewer
          ? fetchedIds
          : Array.from(new Set([...rawIds, ...fetchedIds]));

        const joinedAdvocates = resolvedAdvocates.join(', ');
        const resolvedCaseNo = pickField('case_number', 'suitNumber', 'case_no', 'mk_case_no', 'suit_number');
        const resolvedSuitNo = pickField('suit_no', 'file_code', 'suitNo');

        return {
          ...secondaryMeta,
          ...(matchingFetched || {}),
          ...primaryMeta,
          ...rawSelectedCase,
          ...(fetchedIsStrictlyNewer && matchingFetched ? matchingFetched : {}),
          metadata: { ...secondaryMeta, ...primaryMeta },
          suitNumber: resolvedCaseNo,
          case_number: resolvedCaseNo,
          case_no: resolvedCaseNo,
          mk_case_no: resolvedCaseNo,
          suit_no: resolvedSuitNo,
          file_code: resolvedSuitNo,
          title: pickField('title', 'case_title'),
          case_type: pickField('case_type', 'nature_of_case', 'division') || 'Civil',
          status: pickField('status') || 'Active',
          closure_reason:
            String(pickField('status') || 'Active').trim().toLowerCase() === 'closed'
              ? pickField('closure_reason', 'closureReason')
              : '',
          court: pickField('court'),
          clientName: pickField('clientName', 'client', 'client_name'),
          client: pickField('client', 'clientName', 'client_name'),
          branchName: pickField('branchName', 'branch_name', 'assigned_branch', 'branch'),
          branch: pickField('branch', 'branchName', 'branch_name', 'assigned_branch'),
          leadAdvocate: resolvedAdvocates[0] || '',
          lead_advocate: joinedAdvocates,
          lead_advocates: joinedAdvocates,
          persons_in_conduct: resolvedAdvocates,
          person_in_conduct: joinedAdvocates,
          assistingAdvocates: resolvedAdvocates.slice(1),
          assisting_advocates: resolvedAdvocates.slice(1),
          person_in_conduct_id:
            resolvedAdvocateIds[0] ||
            primaryRec?.person_in_conduct_id ||
            primaryMeta?.person_in_conduct_id ||
            secondaryRec?.person_in_conduct_id ||
            secondaryMeta?.person_in_conduct_id ||
            null,
          person_in_conduct_ids: resolvedAdvocateIds,
          courtStation: pickField('courtStation', 'district', 'court_station'),
          district: pickField('district', 'courtStation', 'court_station'),
          briefSummary: pickField('briefSummary', 'subject_matter', 'brief_summary'),
          subject_matter: pickField('subject_matter', 'briefSummary', 'brief_summary'),
          filingDate: pickField('filingDate', 'date_of_instructions', 'filing_date'),
          date_of_instructions: pickField('date_of_instructions', 'filingDate', 'filing_date'),
          hearing_date: pickField('hearing_date', 'nextHearingDate', 'next_hearing_date'),
          nextHearingDate: pickField('nextHearingDate', 'hearing_date', 'next_hearing_date'),
          file_location: pickField('file_location', 'physical_file_location', 'fileLocation'),
          target: pickField('target'),
          verdict: pickField('verdict'),
          notes: pickField('notes'),
          billing_status: pickField('billing_status', 'billingStatus'),
          payment_status: pickField('payment_status', 'paymentStatus'),
          year_of_closure:
            primaryRec?.year_of_closure ??
            primaryMeta?.year_of_closure ??
            secondaryRec?.year_of_closure ??
            secondaryMeta?.year_of_closure ??
            null,
          progressiveNotes:
            rawSelectedCase.progressiveNotes && rawSelectedCase.progressiveNotes.length > 0
              ? rawSelectedCase.progressiveNotes
              : matchingFetched?.progressiveNotes || rawSelectedCase.progressiveNotes || [],
          fileMovementHistory:
            rawSelectedCase.fileMovementHistory && rawSelectedCase.fileMovementHistory.length > 0
              ? rawSelectedCase.fileMovementHistory
              : matchingFetched?.fileMovementHistory || rawSelectedCase.fileMovementHistory || [],
          transferHistory:
            rawSelectedCase.transferHistory && rawSelectedCase.transferHistory.length > 0
              ? rawSelectedCase.transferHistory
              : matchingFetched?.transferHistory || rawSelectedCase.transferHistory || [],
          parties: rawSelectedCase.parties || matchingFetched?.parties || [],
        };
      })()
    : null;

  // Single authoritative reference for both PocketBase fields and camelCase frontend props
  const selectedCase: any = activeCase;

  // Initialize / resync edit form when activeCase changes (without clobbering active typing for the same case)
  useEffect(() => {
    if (activeCase && !isEditing) {
      setEditForm(buildEditFormFromCase(activeCase));
      setTargetBranchId(branches.find((b) => b.id !== (activeCase.branch_id || activeCase.branchId))?.id || branches[0]?.id || '');
      setNewHearingJudge(activeCase.presiding_judge || activeCase.presidingJudge || '');
      setFromLoc(activeCase.file_location || `${activeCase.branch_name || activeCase.branchName || 'Kampala Central'} Registry Cabinet`);
      setMovedBy(currentUser?.name || '');
      setEditError(null);
      setConfirmDeletePending(false);
    }
  }, [rawSelectedCase?.id, rawSelectedCase?.lastUpdated, fetchedRecord?.id, fetchedRecord?.lastUpdated, isEditing]);

  const currentBranchObj = activeCase
    ? branches.find((b) => b.name === editForm.branch || b.id === (activeCase.branch_id || activeCase.branchId)) || branches[0]
    : branches[0];

  const allBranchStaff = useMemo(
    () => branches.flatMap((b) => (Array.isArray(b?.staff) ? b.staff : [])),
    [branches]
  );

  const handlePersonsChange = useCallback((newPersons: string[], newPersonIds?: (string | null)[]) => {
    const nextIds = newPersonIds ?? newPersons.map(() => null);
    const firstValidIdx = newPersons.findIndex((p) => p.trim());
    const primaryId = firstValidIdx >= 0 ? (nextIds[firstValidIdx] ?? null) : null;

    setEditForm((prev) => ({
      ...prev,
      persons_in_conduct: newPersons,
      person_in_conduct_ids: nextIds,
      person_in_conduct: newPersons.filter((p) => p.trim()).join(', '),
      person_in_conduct_id: primaryId,
    }));
  }, []);

  const caseDocs = activeCase ? documents.filter((d) => d.caseId === activeCase.id) : [];
  const caseHearings = activeCase ? hearings.filter((h) => h.caseId === activeCase.id) : [];

  const STAGES: CaseStage[] = [
    'Pleadings & Defense',
    'Mediation & Scheduling',
    'Trial (Plaintiff Stage)',
    'Trial (Defense Stage)',
    'Final Legal Submissions',
    'Judgment / Ruling Reserved',
    'Decree & Execution',
    'Disposed & Closed',
  ];

  const handleStageChange = async (newStage: CaseStage) => {
    if (!activeCase) return;
    if (!canUserModifyCase(getEffectiveUser(currentUser), activeCase)) {
      showCleanMessage('View-Only Access: Modifications are restricted to cases belonging to your assigned branch.', 'warning');
      return;
    }
    try {
      const ok = await updateCaseStage(activeCase.id, newStage);
      if (ok) {
        setFetchedRecord((prev: any) => (prev ? { ...prev, stage: newStage } : prev));
      }
    } catch (err: any) {
      console.error('Stage change error:', err);
      showCleanMessage(err?.message || 'Could not update case stage.', 'error');
    }
  };

  const handleQuickStatusChange = async (newStatus: string) => {
    if (!activeCase || !canUserModifyCase(getEffectiveUser(currentUser), activeCase)) {
      showCleanMessage('View-Only Access: Status changes are restricted to cases belonging to your assigned branch.', 'warning');
      return;
    }
    setIsUpdatingStatus(true);
    try {
      const statusUpdate: Partial<CaseItem> = {
        status: newStatus as any,
        closure_reason: newStatus === 'Closed' ? (activeCase.closure_reason || '') : '',
        year_of_closure:
          newStatus === 'Closed' || newStatus === 'Archived'
            ? activeCase.year_of_closure || new Date().getFullYear()
            : activeCase.year_of_closure ?? null,
      };
      const saved = await updateCase(activeCase.id, statusUpdate);
      if (saved) {
        setFetchedRecord(saved);
        showCleanMessage(`Case status updated to "${newStatus}".`, 'success');
      }
    } catch (err: any) {
      console.error('Quick status change error:', err);
      showCleanMessage(err?.message || 'Failed to update case status.', 'error');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleQuickClosureReasonChange = async (newClosureReason: string) => {
    if (!activeCase || !canUserModifyCase(getEffectiveUser(currentUser), activeCase)) {
      showCleanMessage('View-Only Access: Status changes are restricted to cases belonging to your assigned branch.', 'warning');
      return;
    }
    setIsUpdatingStatus(true);
    try {
      const saved = await updateCase(activeCase.id, {
        status: 'Closed' as any,
        closure_reason: newClosureReason,
      });
      if (saved) {
        setFetchedRecord(saved);
        showCleanMessage(
          newClosureReason ? `Closure type updated to "${newClosureReason}".` : 'Closure type cleared.',
          'success'
        );
      }
    } catch (err: any) {
      console.error('Quick closure reason change error:', err);
      showCleanMessage(err?.message || 'Failed to update closure type.', 'error');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleRequestDeleteCase = () => {
    if (!activeCase) return;
    const effective = getEffectiveUser(currentUser);
    if (!canUserModifyCase(effective, activeCase)) {
      showCleanMessage(
        `View-Only Access: You can only delete cases belonging to your assigned branch (${effective?.branchName || currentUser?.branchName || 'your station'}).`,
        'warning'
      );
      return;
    }
    setConfirmDeletePending(true);
  };

  const handleConfirmDeleteCase = async () => {
    if (!activeCase) return;
    const effective = getEffectiveUser(currentUser);
    if (!canUserModifyCase(effective, activeCase)) {
      showCleanMessage(
        `View-Only Access: You can only delete cases belonging to your assigned branch (${effective?.branchName || currentUser?.branchName || 'your station'}).`,
        'warning'
      );
      setConfirmDeletePending(false);
      return;
    }

    setIsDeleting(true);
    try {
      const ok = await deleteCase(activeCase.id);
      if (ok) {
        showCleanMessage('Case record deleted.', 'success');
        setConfirmDeletePending(false);
        setSelectedCase(null);
        setFetchedRecord(null);
      } else {
        showCleanMessage('Could not delete case from Supabase. Please check your permissions or connection.', 'error');
      }
    } catch (err: any) {
      showCleanMessage(`Delete failed: ${err?.message || 'Unknown error'}`, 'error');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveUser = getEffectiveUser(currentUser);
    const isKampalaAdminActor = isKampalaCaseEditAdminUser(effectiveUser);
    if (!activeCase || !canUserModifyCase(effectiveUser, activeCase)) {
      showCleanMessage(
        isKampalaAdminActor
          ? 'View-Only Access: You can only edit or update cases belonging to the Kampala branch.'
          : `View-Only Access: You can only edit cases belonging to your assigned branch (${effectiveUser?.branchName || currentUser?.branchName || 'your station'}).`,
        'warning'
      );
      return;
    }
    if (isKampalaAdminActor && editForm.branch && !isKampalaBranch({ branchName: editForm.branch })) {
      showCleanMessage(
        'Permission Denied: You can only save updates for cases belonging to the Kampala branch.',
        'warning'
      );
      return;
    }
    if (!editForm.title.trim()) return;

    const validPairs = editForm.persons_in_conduct
      .map((p, idx) => ({
        name: p.trim(),
        id: editForm.person_in_conduct_ids[idx] ? String(editForm.person_in_conduct_ids[idx]).trim() : null,
      }))
      .filter((entry) => Boolean(entry.name));
    const validPersons = validPairs.map((entry) => entry.name);
    const validPersonIds = validPairs
      .map((entry) => entry.id)
      .filter((id): id is string => Boolean(id));
    const primaryLead = validPersons[0] || '';
    const primaryLeadId = validPairs[0]?.id || (validPersons.length > 0 ? editForm.person_in_conduct_id : null) || null;
    const assistingAdvocates = validPersons.slice(1);
    const combinedPersons = validPersons.join(', ');

    const trimmedYearOfClosure = String(editForm.year_of_closure ?? '').trim();
    const submitHasYearOfClosure = trimmedYearOfClosure !== '';
    const resolvedStatus = submitHasYearOfClosure
      ? 'Closed'
      : (editForm.status || activeCase.status || 'Active');
    const submitClosureReason = normalizeClosureReasonForForm(editForm.closure_reason);
    const focusEditField = (fieldId: string) => {
      const el = typeof document !== 'undefined' ? document.getElementById(fieldId) : null;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus();
      }
    };

    if (submitHasYearOfClosure && editForm.status !== 'Closed') {
      setEditForm((prev) => ({ ...prev, status: 'Closed' }));
    }

    if (submitHasYearOfClosure || resolvedStatus === 'Closed') {
      if (
        submitClosureReason !== 'Closed by Judgement' &&
        submitClosureReason !== 'Closed by Client'
      ) {
        const msg =
          'Closure Type Required: Please choose either "Closed by Judgement" or "Closed by Client" before saving.';
        setEditError(msg);
        showCleanMessage(msg, 'warning');
        focusEditField('edit_yoc_closure_reason');
        return;
      }

      if (submitClosureReason === 'Closed by Judgement' && !editForm.verdict.trim()) {
        const msg =
          'Verdict Required: Please enter the verdict before saving a case Closed by Judgement.';
        setEditError(msg);
        showCleanMessage(msg, 'warning');
        focusEditField('edit_verdict');
        return;
      }

      if (submitClosureReason === 'Closed by Client' && !editForm.notes.trim()) {
        const msg =
          'Matter Notes Required: Please state the reason for closure in Matter Notes before saving a case Closed by Client.';
        setEditError(msg);
        showCleanMessage(msg, 'warning');
        focusEditField('edit_notes');
        return;
      }
    }

    const selectedBranchMeta = resolveCaseBranchForSave(
      {
        branch: editForm.branch || activeCase.branch_name || activeCase.branch || DEFAULT_HQ_BRANCH_NAME,
        branchId:
          branches.find((b) => b.name === editForm.branch)?.id ||
          activeCase.branch_id ||
          activeCase.branchId,
      },
      effectiveUser
    );

    if (!selectedBranchMeta.branchId?.trim() || !selectedBranchMeta.branchName?.trim()) {
      setEditError('Active Branch Required: Please assign a valid branch before saving case changes.');
      return;
    }

    setIsSavingEdit(true);
    setEditError(null);
    const editingCaseId = String(activeCase.id || selectedCase.id);
    try {
      const saved = await updateCase(editingCaseId, {
        title: editForm.title.trim(),
        case_title: editForm.title.trim(),
        case_number: editForm.case_number.trim(),
        case_no: editForm.case_number.trim(),
        mk_case_no: editForm.case_number.trim(),
        suitNumber: editForm.case_number.trim(),
        suit_no: editForm.suit_no.trim(),
        file_code: editForm.suit_no.trim(),
        client: editForm.client.trim(),
        clientName: editForm.client.trim(),
        client_name: editForm.client.trim(),
        branch: selectedBranchMeta.branchName,
        branchName: selectedBranchMeta.branchName,
        assigned_branch: selectedBranchMeta.branchName,
        branch_name: selectedBranchMeta.branchName,
        branchId: selectedBranchMeta.branchId,
        branch_id: selectedBranchMeta.branchId,
        case_type: editForm.case_type,
        nature_of_case: editForm.case_type,
        division: editForm.case_type as any,
        status: resolvedStatus as any,
        closure_reason: resolvedStatus === 'Closed' ? submitClosureReason : '',
        date_of_instructions: editForm.date_of_instructions,
        filingDate: editForm.date_of_instructions,
        hearing_date: editForm.hearing_date,
        nextHearingDate: editForm.hearing_date,
        court: editForm.court.trim(),
        district: editForm.district.trim(),
        courtStation: editForm.district.trim(),
        person_in_conduct: combinedPersons,
        persons_in_conduct: validPersons,
        person_in_conduct_id: primaryLeadId,
        person_in_conduct_ids: validPersonIds,
        employee_id: primaryLeadId,
        lead_advocate_id: primaryLeadId,
        leadAdvocate: primaryLead,
        assistingAdvocates: assistingAdvocates,
        file_location: editForm.file_location.trim(),
        physical_file_location: editForm.file_location.trim(),
        target: editForm.target.trim(),
        subject_matter: editForm.subject_matter.trim(),
        briefSummary: editForm.subject_matter.trim(),
        notes: editForm.notes.trim(),
        year_of_closure: trimmedYearOfClosure
          ? Number(trimmedYearOfClosure)
          : (resolvedStatus === 'Closed' || resolvedStatus === 'Archived')
          ? (activeCase.year_of_closure || new Date().getFullYear())
          : null,
        billing_status: editForm.billing_status.trim(),
        payment_status: editForm.payment_status.trim(),
        verdict: editForm.verdict.trim(),
      } as any);
      if (!saved) {
        const msg = 'Could not save case updates. Please verify your permissions and connection.';
        setEditError(msg);
        showCleanMessage(msg, 'error');
        return;
      }
      if (lastCaseIdRef.current === editingCaseId || (saved.id && lastCaseIdRef.current === String(saved.id))) {
        if (saved.id) {
          lastCaseIdRef.current = String(saved.id);
        }
        setFetchedRecord(saved);
        setEditForm(buildEditFormFromCase(saved));
        setIsEditing(false);
      }
      showCleanMessage('Case record updated and saved.', 'success');
    } catch (err: any) {
      console.error('Update case error:', err);
      const errMsg = err?.message || 'Failed to save case updates.';
      setEditError(errMsg);
      showCleanMessage(errMsg, 'error');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const effective = getEffectiveUser(currentUser);
    if (
      !isUserAdmin(effective) ||
      isKampalaCaseEditAdminUser(effective) ||
      !userPermissions?.canEditCases
    ) {
      showCleanMessage('Permission Denied: Only Super Administrators can transfer cases between branches.', 'warning');
      return;
    }
    if (!targetBranchId || !transferReason.trim()) return;
    setIsSubmittingTrail(true);
    try {
      await transferCaseToBranch(selectedCase.id, targetBranchId, transferReason);
      setIsTransferring(false);
      setTransferReason('');
    } catch (err: any) {
      console.error('Transfer submit error:', err);
      showCleanMessage(err?.message || 'Could not transfer case branch.', 'error');
    } finally {
      setIsSubmittingTrail(false);
    }
  };

  const handleScheduleHearing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canUserModifyCase(getEffectiveUser(currentUser), selectedCase)) {
      showCleanMessage('View-Only Access: You can only schedule hearings for cases in your assigned branch.', 'warning');
      return;
    }
    if (!newHearingDate || !newHearingPurpose.trim()) return;

    setIsSubmittingTrail(true);
    try {
      const allCaseAdvocates = extractCaseAdvocateNames(selectedCase);
      await addHearing({
        caseId: selectedCase.id,
        suitNumber: selectedCase.suitNumber,
        caseTitle: selectedCase.title,
        hearingDate: newHearingDate,
        hearingTime: newHearingTime,
        courtName: selectedCase.court,
        division: selectedCase.division,
        courtRoom: 'Courtroom / Chamber',
        presidingJudge: newHearingJudge || selectedCase.presidingJudge,
        hearingPurpose: newHearingPurpose,
        leadCounsel: allCaseAdvocates[0] || selectedCase.leadAdvocate,
        assignedAdvocates: allCaseAdvocates.length > 0 ? allCaseAdvocates : [selectedCase.leadAdvocate].filter(Boolean),
        status: 'Scheduled',
        branchId: selectedCase.branchId,
      });

      setIsSchedulingHearing(false);
      setNewHearingPurpose('');
      setNewHearingDate('');
    } catch (err: any) {
      console.error('Schedule hearing error:', err);
      showCleanMessage(err?.message || 'Could not schedule hearing.', 'error');
    } finally {
      setIsSubmittingTrail(false);
    }
  };

  const handleDocumentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canUserModifyCase(getEffectiveUser(currentUser), selectedCase)) {
      showCleanMessage('View-Only Access: You can only upload documents for cases in your assigned branch.', 'warning');
      return;
    }
    if (!docTitle.trim()) return;

    setIsSubmittingTrail(true);
    try {
      await addDocument({
        caseId: selectedCase.id,
        suitNumber: selectedCase.suitNumber,
        title: docTitle,
        documentType: docType,
        fileFormat: 'pdf',
        fileSize: '2.4 MB',
        filingDate: new Date().toISOString().split('T')[0],
        filedBy: currentUser?.name || 'System User',
        courtRegistryStamp: true,
        summary: docSummary || 'Pleading indexed in centralized registry.',
        version: 1,
      });

      setIsUploadingDoc(false);
      setDocTitle('');
      setDocSummary('');
    } catch (err: any) {
      console.error('Document index error:', err);
      showCleanMessage(err?.message || 'Could not index document.', 'error');
    } finally {
      setIsSubmittingTrail(false);
    }
  };

  const handleMovementSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canUserModifyCase(getEffectiveUser(currentUser), selectedCase)) {
      showCleanMessage('View-Only Access: You can only record file movements for cases in your assigned branch.', 'warning');
      return;
    }
    if (!toLoc.trim() || !movementReason.trim()) return;

    setIsSubmittingTrail(true);
    try {
      const ok = await addFileMovement(selectedCase.id, {
        fromLocation: fromLoc.trim() || selectedCase.file_location || 'Registry Intake',
        toLocation: toLoc.trim(),
        movedBy: movedBy.trim() || currentUser?.name || 'System User',
        receivedBy: receivedBy.trim() || undefined,
        reason: movementReason.trim(),
        status: movementStatus,
      });

      if (ok !== false) {
        setFetchedRecord((prev: any) => (prev ? { ...prev, file_location: toLoc.trim() } : prev));
        setIsRecordingMovement(false);
        setToLoc('');
        setMovementReason('');
        setReceivedBy('');
      }
    } catch (err: any) {
      console.error('Movement submit error:', err);
      showCleanMessage(err?.message || 'Could not save file movement.', 'error');
    } finally {
      setIsSubmittingTrail(false);
    }
  };

  const handleProgressiveNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canUserAddCaseNote(getEffectiveUser(currentUser), selectedCase)) {
      showCleanMessage('View-Only Access: You can only add notes for cases in your assigned branch.', 'warning');
      return;
    }
    if (!noteContent.trim()) return;

    setIsSubmittingTrail(true);
    try {
      const ok = await addProgressiveNote(selectedCase.id, {
        author: currentUser?.name || 'System User',
        authorRole: resolveRoleDisplayTitle(currentUser?.role, currentUser?.roleTitle, currentUser?.roleId),
        category: noteCategory,
        content: noteContent.trim(),
      });

      if (ok !== false) {
        setNoteContent('');
        setIsAddingNote(false);
      }
    } catch (err: any) {
      console.error('Progressive note submit error:', err);
      showCleanMessage(err?.message || 'Could not save progressive note.', 'error');
    } finally {
      setIsSubmittingTrail(false);
    }
  };

  const handleQuickNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canUserAddCaseNote(getEffectiveUser(currentUser), selectedCase)) {
      showCleanMessage('View-Only Access: You can only add notes for cases in your assigned branch.', 'warning');
      return;
    }
    if (!quickNoteContent.trim()) return;

    setIsSubmittingTrail(true);
    try {
      const ok = await addProgressiveNote(selectedCase.id, {
        author: currentUser?.name || 'System User',
        authorRole: resolveRoleDisplayTitle(currentUser?.role, currentUser?.roleTitle, currentUser?.roleId),
        category: quickNoteCategory,
        content: quickNoteContent.trim(),
      });

      if (ok !== false) {
        setQuickNoteContent('');
      }
    } catch (err: any) {
      console.error('Quick note submit error:', err);
      showCleanMessage(err?.message || 'Could not save quick note.', 'error');
    } finally {
      setIsSubmittingTrail(false);
    }
  };

  const handleCopyNote = (id: string, text: string) => {
    try {
      navigator.clipboard?.writeText(text);
      setCopiedNoteId(id);
      setTimeout(() => setCopiedNoteId(null), 2000);
    } catch (e) {}
  };

  const editHasYearOfClosure = String(editForm.year_of_closure ?? '').trim() !== '';
  const isEditClosureRequired = editForm.status === 'Closed' || editHasYearOfClosure;
  const normalizedEditClosureReason = normalizeClosureReasonForForm(editForm.closure_reason);
  const isEditVerdictRequired =
    isEditClosureRequired && normalizedEditClosureReason === 'Closed by Judgement';
  const isEditNotesRequiredForClientClosure =
    isEditClosureRequired && normalizedEditClosureReason === 'Closed by Client';

  const setEdit = (k: string, v: any) => {
    setEditForm((prev) => {
      const next = {
        ...prev,
        [k]: v,
      };
      if (k === 'year_of_closure' && String(v ?? '').trim() !== '') {
        next.status = 'Closed';
      }
      if (k === 'status' && v !== 'Closed' && String(next.year_of_closure ?? '').trim() === '') {
        next.closure_reason = '';
      }
      return next;
    });
  };

  // If no case is selected (modal closed), return null so nothing renders and no null properties are accessed
  if (!rawSelectedCase || !selectedCase) {
    return null;
  }

  const effectiveUserForEdit = getEffectiveUser(currentUser);
  if (isFinanceAssistant(effectiveUserForEdit)) {
    return null;
  }
  const isManagingPartnerRole = isManagingPartnerUser(effectiveUserForEdit);
  const isKampalaAdminScoped = isKampalaCaseEditAdminUser(effectiveUserForEdit);
  const canModifyThisCase = canUserModifyCase(effectiveUserForEdit, selectedCase);
  const canAddNotesToCase = canUserAddCaseNote(effectiveUserForEdit, selectedCase);
  const isBranchStaffUser = !isUserAdmin(effectiveUserForEdit) || isKampalaAdminScoped;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/50 backdrop-blur-2xs flex items-center justify-center p-2 sm:p-6">
      <div className="relative w-full max-w-4xl bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200/80 dark:border-slate-800 overflow-hidden flex flex-col max-h-[96vh] sm:max-h-[92vh]">
        {/* Header */}
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 sm:gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm leading-tight flex-wrap">
              {selectedCase.case_number || selectedCase.suitNumber ? (
                <span className="font-mono tabular-nums font-semibold text-[#1D2D3E] dark:text-[#EAECEE] bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-full" title="MK Case No.">
                  MK: {selectedCase.case_number || selectedCase.suitNumber}
                </span>
              ) : (
                <span className="text-sm italic text-[#556B82] dark:text-[#8A9DB2] bg-slate-50 dark:bg-slate-800 px-2 py-0.5 rounded-full border border-slate-200 dark:border-slate-700">
                  No MK file number assigned
                </span>
              )}
              {selectedCase.suit_no && (
                <>
                  <span className="text-slate-300 dark:text-slate-600">·</span>
                  <span className="font-mono tabular-nums font-semibold text-blue-900 dark:text-blue-200 bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/60 px-2 py-0.5 rounded-full text-sm leading-tight" title="Court Registry Identifier">
                    Court Suit No: {selectedCase.suit_no}
                  </span>
                </>
              )}
              {selectedCase.firmRefNumber && selectedCase.firmRefNumber !== (selectedCase.case_number || selectedCase.suitNumber) && (
                <>
                  <span className="text-slate-300 dark:text-slate-600">·</span>
                  <span className="text-[#556B82] dark:text-[#8A9DB2] font-mono tabular-nums">{selectedCase.firmRefNumber}</span>
                </>
              )}
              <span className="text-slate-300 dark:text-slate-600">·</span>
              <span className="text-blue-700 dark:text-blue-400 font-medium">{selectedCase.branchName || selectedCase.branch}</span>
              {isLoadingRecord && (
                <span className="inline-flex items-center gap-1 text-xs text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/50 px-2.5 py-0.5 rounded-full font-medium border border-blue-200 dark:border-blue-800/60">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Syncing Supabase...</span>
                </span>
              )}
            </div>
            <h2 className="text-lg font-bold text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">
              {selectedCase.title || 'Untitled Matter'}
            </h2>
          </div>

          <div className="flex items-center gap-2 flex-wrap justify-end">
            {!canModifyThisCase && (
              <span className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/60 px-2.5 py-1 rounded-full font-medium flex items-center gap-1.5 shadow-2xs">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
                <span>
                  {isManagingPartnerRole
                    ? 'View Only · Kampala Office Only for Editing (Notes & Export Enabled)'
                    : isKampalaAdminScoped
                    ? 'View Only · Edit Access Restricted to Kampala Office'
                    : `View Only · Assigned Branch: ${effectiveUserForEdit?.branchName || currentUser?.branchName || 'Restricted'}`}
                </span>
              </span>
            )}

            {userPermissions?.canDeleteCases && (
              confirmDeletePending && canModifyThisCase ? (
                <div className="flex items-center gap-1.5 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 px-2 py-1 rounded-lg">
                  <span className="text-[11px] font-semibold text-rose-800 dark:text-rose-200">Delete permanently?</span>
                  <button
                    type="button"
                    onClick={handleConfirmDeleteCase}
                    disabled={isDeleting || !canModifyThisCase}
                    className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[11px] font-semibold disabled:opacity-50"
                  >
                    {isDeleting ? 'Deleting...' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeletePending(false)}
                    disabled={isDeleting}
                    className="px-2 py-0.5 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded text-[11px] font-medium"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleRequestDeleteCase}
                  disabled={isDeleting || !canModifyThisCase}
                  className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-medium text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 border border-rose-200 dark:border-rose-800/60 transition-colors disabled:opacity-45 disabled:cursor-not-allowed disabled:bg-slate-100 dark:disabled:bg-slate-800 disabled:text-slate-400 disabled:border-slate-200 dark:disabled:border-slate-700"
                  title={
                    canModifyThisCase
                      ? 'Permanently delete case from Supabase'
                      : `View-Only: Delete disabled for cases outside ${effectiveUserForEdit?.branchName || currentUser?.branchName || 'your assigned branch'}`
                  }
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete</span>
                </button>
              )
            )}

            {userPermissions?.canEditCases && (
              <button
                type="button"
                onClick={() => {
                  if (!canModifyThisCase) return;
                  if (activeCase) {
                    setEditForm(buildEditFormFromCase(activeCase));
                  }
                  setEditError(null);
                  setIsEditing(!isEditing);
                }}
                disabled={!canModifyThisCase}
                title={
                  canModifyThisCase
                    ? 'Edit case details'
                    : isKampalaAdminScoped
                    ? 'View-Only: Editing is restricted to Kampala Office cases'
                    : `View-Only: Editing disabled for cases outside ${effectiveUserForEdit?.branchName || currentUser?.branchName || 'your assigned branch'}`
                }
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border disabled:opacity-45 disabled:cursor-not-allowed disabled:bg-slate-100 dark:disabled:bg-slate-800 disabled:text-slate-400 disabled:border-slate-200 dark:disabled:border-slate-700 ${
                  isEditing
                    ? 'bg-[#0070F2] text-white border-[#0070F2]'
                    : 'bg-white dark:bg-[#1D232A] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-[#1D2D3E] dark:text-[#EAECEE] border-[#D9DFE6] dark:border-[#2E3742]'
                }`}
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>{isEditing ? 'Cancel Edit' : 'Edit Form'}</span>
              </button>
            )}

            <button
              onClick={() => setSelectedCase(null)}
              className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Edit Form Mode */}
        {isEditing && canModifyThisCase && userPermissions?.canEditCases ? (
          <form onSubmit={handleEditSubmit} className="p-6 overflow-y-auto space-y-6 text-xs flex-1">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
              <span className="font-bold text-slate-900 dark:text-slate-100 text-sm">Edit Case Record</span>
              <span className="text-slate-400 text-[11px]">Update fields as per firm structure</span>
            </div>

            {editError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-xs font-medium">
                {editError}
              </div>
            )}

            {/* Card 1: Case details */}
            <div className="border border-slate-200/80 dark:border-slate-800 rounded-2xl p-5 bg-white dark:bg-slate-900 shadow-xs space-y-4">
              <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100 font-bold border-b border-slate-100 dark:border-slate-800 pb-2 text-sm">
                <Scale className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Case details</span>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                {/* 1. Branch */}
                <div className="space-y-1.5">
                  <label className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('branch', 'Branch').label} *
                  </label>
                  <select
                    value={editForm.branch}
                    onChange={(e) => setEdit('branch', e.target.value)}
                    disabled={isBranchStaffUser}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600 disabled:opacity-85 disabled:bg-slate-100 dark:disabled:bg-slate-800/60"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.name}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  {isBranchStaffUser && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {isKampalaAdminScoped
                        ? 'Editing and branch custody are restricted to Kampala Office cases.'
                        : 'Branch staff cannot reassign case branch custody.'}
                    </p>
                  )}
                </div>

                {/* 2. MK Case No. */}
                <div className="space-y-1.5">
                  <label htmlFor="edit_case_number" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('caseNumber', 'MK Case No.').label}
                    {getField('caseNumber', 'MK Case No.').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <input
                    id="edit_case_number"
                    type="text"
                    value={editForm.case_number}
                    onChange={(e) => setEdit('case_number', e.target.value)}
                    placeholder="e.g. MKA/2026/012"
                    className="w-full font-mono tabular-nums bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                </div>

                {/* Suit No. (Court Registry Identifier) */}
                <div className="space-y-1.5">
                  <label htmlFor="edit_suit_no" className="block font-medium text-slate-700 dark:text-slate-300">
                    Suit No.
                  </label>
                  <input
                    id="edit_suit_no"
                    type="text"
                    value={editForm.suit_no}
                    onChange={(e) => setEdit('suit_no', e.target.value)}
                    placeholder="e.g. HCT-00-CC-CS-0245-2026"
                    className="w-full font-mono tabular-nums bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                  <p className="text-[11px] text-slate-400 mt-1">
                    Unique identifier assigned by the court registry
                  </p>
                </div>

                {/* 3. Client Full Name/Entity */}
                <div className="space-y-1.5">
                  <label htmlFor="edit_client" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('clientName', 'Client Full Name / Entity').label}
                    {getField('clientName', 'Client Full Name / Entity').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <input
                    id="edit_client"
                    type="text"
                    value={editForm.client}
                    onChange={(e) => setEdit('client', e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                </div>

                {/* 4. Case Title */}
                <div className="space-y-1.5">
                  <label htmlFor="edit_title" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('title', 'Case Title').label}
                    {getField('title', 'Case Title').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <input
                    id="edit_title"
                    type="text"
                    required={getField('title', 'Case Title').isMandatory}
                    value={editForm.title}
                    onChange={(e) => setEdit('title', e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600 font-medium"
                  />
                </div>

                {/* 5. Nature of case */}
                <div className="space-y-1.5">
                  <label className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('caseType', 'Nature of case').label}
                    {getField('caseType', 'Nature of case').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <select
                    value={editForm.case_type}
                    onChange={(e) => setEdit('case_type', e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  >
                    {editForm.case_type && !(CASE_TYPES as readonly string[]).includes(editForm.case_type) && (
                      <option value={editForm.case_type}>{editForm.case_type}</option>
                    )}
                    {CASE_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 6. Status */}
                <div className="space-y-1.5">
                  <label className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('status', 'Status').label}
                    {getField('status', 'Status').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <select
                    value={editForm.status}
                    onChange={(e) => setEdit('status', e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  >
                    {editForm.status && !CASE_STATUSES.some((s) => s.value === editForm.status) && (
                      <option value={editForm.status}>{editForm.status}</option>
                    )}
                    {CASE_STATUSES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  {isEditClosureRequired && (
                    <div className="pt-1.5 space-y-1">
                      <label htmlFor="edit_closure_reason" className="block font-medium text-slate-700 dark:text-slate-300">
                        Closure Type <span className="text-rose-600 font-bold">*</span>
                      </label>
                      <select
                        id="edit_closure_reason"
                        value={normalizedEditClosureReason}
                        onChange={(e) => setEdit('closure_reason', e.target.value)}
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                      >
                        <option value="">Select closure type...</option>
                        {normalizedEditClosureReason &&
                          !CASE_CLOSURE_REASONS.some((opt) => opt.value === normalizedEditClosureReason) && (
                            <option value={normalizedEditClosureReason}>{normalizedEditClosureReason}</option>
                          )}
                        {CASE_CLOSURE_REASONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {isEditVerdictRequired
                          ? 'Verdict is required in Closure & billing below.'
                          : isEditNotesRequiredForClientClosure
                          ? 'Reason for closure is required in Matter Notes below (Verdict not required).'
                          : 'Required: choose Closed by Judgement or Closed by Client.'}
                      </p>
                    </div>
                  )}
                </div>

                {/* 7. Date of instructions */}
                <div className="space-y-1.5">
                  <label htmlFor="edit_doi" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('dateOfInstructions', 'Date of instructions').label}
                    {getField('dateOfInstructions', 'Date of instructions').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <input
                    id="edit_doi"
                    type="date"
                    value={editForm.date_of_instructions}
                    onChange={(e) => setEdit('date_of_instructions', e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 tabular-nums focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                </div>

                {/* 8. Hearing date */}
                <div className="space-y-1.5">
                  <label htmlFor="edit_hearing" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('nextHearingDate', 'Hearing date').label}
                    {getField('nextHearingDate', 'Hearing date').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <input
                    id="edit_hearing"
                    type="date"
                    value={editForm.hearing_date}
                    onChange={(e) => setEdit('hearing_date', e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 tabular-nums focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                </div>

                {/* 9. Court */}
                <div className="space-y-1.5">
                  <label htmlFor="edit_court" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('court', 'Court').label}
                    {getField('court', 'Court').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <input
                    id="edit_court"
                    type="text"
                    value={editForm.court}
                    onChange={(e) => setEdit('court', e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                </div>

                {/* 10. District */}
                <div className="space-y-1.5">
                  <label htmlFor="edit_district" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('district', 'District').label}
                    {getField('district', 'District').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <select
                    id="edit_district"
                    value={editForm.district}
                    onChange={(e) => setEdit('district', e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  >
                    <option value="">Select district...</option>
                    {UGANDA_DISTRICTS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Card 2: Client & file */}
            <div className="border border-slate-200/80 dark:border-slate-800 rounded-2xl p-5 bg-white dark:bg-slate-900 shadow-xs space-y-4">
              <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100 font-bold border-b border-slate-100 dark:border-slate-800 pb-2 text-sm">
                <FolderOpen className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span>Client & file</span>
              </div>

              <div className="space-y-4">
                <PersonsInConductField
                  persons={editForm.persons_in_conduct}
                  personIds={editForm.person_in_conduct_ids}
                  onChange={handlePersonsChange}
                  staffOptions={allBranchStaff}
                  preferredBranchId={currentBranchObj?.id}
                  preferredBranchName={currentBranchObj?.name || editForm.branch}
                  idPrefix="edit-case-person"
                />

                <div className="grid gap-4 md:grid-cols-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <div className="space-y-1.5">
                    <label htmlFor="edit_file_loc" className="block font-medium text-slate-700 dark:text-slate-300">
                      {getField('fileLocation', 'Location of physical file').label}
                      {getField('fileLocation', 'Location of physical file').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                    </label>
                    <input
                      id="edit_file_loc"
                      type="text"
                      value={editForm.file_location}
                      onChange={(e) => setEdit('file_location', e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="edit_target" className="block font-medium text-slate-700 dark:text-slate-300">
                      {getField('target', 'Target').label}
                      {getField('target', 'Target').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                    </label>
                    <input
                      id="edit_target"
                      type="text"
                      value={editForm.target}
                      onChange={(e) => setEdit('target', e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Card 3: Matter details */}
            <div className="border border-slate-200/80 dark:border-slate-800 rounded-2xl p-5 bg-white dark:bg-slate-900 shadow-xs space-y-4">
              <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100 font-bold border-b border-slate-100 dark:border-slate-800 pb-2 text-sm">
                <FileText className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>Matter details</span>
              </div>

              <div className="grid gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="edit_subject" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('subjectMatter', 'Subject matter').label}
                    {getField('subjectMatter', 'Subject matter').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <textarea
                    id="edit_subject"
                    rows={3}
                    value={editForm.subject_matter}
                    onChange={(e) => setEdit('subject_matter', e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="edit_notes" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('notes', 'Matter Notes').label}
                    {(isEditNotesRequiredForClientClosure || getField('notes', 'Matter Notes').isMandatory) && (
                      <span className="text-rose-600 font-bold ml-1">*</span>
                    )}
                  </label>
                  <textarea
                    id="edit_notes"
                    rows={3}
                    value={editForm.notes}
                    onChange={(e) => setEdit('notes', e.target.value)}
                    placeholder={
                      isEditNotesRequiredForClientClosure
                        ? 'Required: state the reason for closure by client...'
                        : undefined
                    }
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                  {isEditNotesRequiredForClientClosure && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-400">
                      Required for Closed by Client: state the reason for closure before saving.
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Card 4: Closure & billing */}
            <div className="border border-slate-200/80 dark:border-slate-800 rounded-2xl p-5 bg-white dark:bg-slate-900 shadow-xs space-y-4">
              <div className="text-slate-900 dark:text-slate-100 font-bold border-b border-slate-100 dark:border-slate-800 pb-2 text-sm">
                <span>Closure & billing</span>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="edit_yoc" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('yearOfClosure', 'Year of closure').label}
                    {getField('yearOfClosure', 'Year of closure').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <input
                    id="edit_yoc"
                    type="number"
                    value={editForm.year_of_closure}
                    onChange={(e) => setEdit('year_of_closure', e.target.value)}
                    className="w-full font-mono tabular-nums bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                  {editHasYearOfClosure && (
                    <p className="text-[11px] text-blue-700 dark:text-blue-400">
                      Case status automatically set to Closed.
                    </p>
                  )}
                </div>

                {isEditClosureRequired && (
                  <div className="space-y-1.5">
                    <label htmlFor="edit_yoc_closure_reason" className="block font-medium text-slate-700 dark:text-slate-300">
                      Closure Type <span className="text-rose-600 font-bold">*</span>
                    </label>
                    <select
                      id="edit_yoc_closure_reason"
                      value={normalizedEditClosureReason}
                      onChange={(e) => setEdit('closure_reason', e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                    >
                      <option value="">Select closure type...</option>
                      {normalizedEditClosureReason &&
                        !CASE_CLOSURE_REASONS.some((opt) => opt.value === normalizedEditClosureReason) && (
                          <option value={normalizedEditClosureReason}>{normalizedEditClosureReason}</option>
                        )}
                      {CASE_CLOSURE_REASONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {isEditVerdictRequired
                        ? 'Enter the verdict below before saving.'
                        : isEditNotesRequiredForClientClosure
                        ? 'State the reason for closure in Matter Notes above.'
                        : 'Choose Closed by Judgement or Closed by Client.'}
                    </p>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label htmlFor="edit_billing" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('billingStatus', 'Billing status').label}
                    {getField('billingStatus', 'Billing status').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <input
                    id="edit_billing"
                    type="text"
                    value={editForm.billing_status}
                    onChange={(e) => setEdit('billing_status', e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="edit_payment" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('paymentStatus', 'Payment status').label}
                    {getField('paymentStatus', 'Payment status').isMandatory && <span className="text-rose-600 font-bold ml-1">*</span>}
                  </label>
                  <input
                    id="edit_payment"
                    type="text"
                    value={editForm.payment_status}
                    onChange={(e) => setEdit('payment_status', e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div className="space-y-1.5 md:col-span-2">
                  <label htmlFor="edit_verdict" className="block font-medium text-slate-700 dark:text-slate-300">
                    {getField('verdict', 'Verdict').label}
                    {(isEditVerdictRequired || (!isEditNotesRequiredForClientClosure && getField('verdict', 'Verdict').isMandatory)) && (
                      <span className="text-rose-600 font-bold ml-1">*</span>
                    )}
                  </label>
                  <textarea
                    id="edit_verdict"
                    rows={2}
                    value={editForm.verdict}
                    onChange={(e) => setEdit('verdict', e.target.value)}
                    placeholder={
                      isEditVerdictRequired
                        ? 'Required: enter court ruling, judgment, or verdict...'
                        : undefined
                    }
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-blue-600"
                  />
                  {isEditVerdictRequired && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-400">
                      Required for Closed by Judgement: enter the verdict before saving.
                    </p>
                  )}
                  {isEditNotesRequiredForClientClosure && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Not required for Closed by Client — enter the reason for closure in Matter Notes above.
                    </p>
                  )}
                </div>
              </div>
            </div>

            {editError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-xs font-medium">
                {editError}
              </div>
            )}

            {/* Save Buttons */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              {confirmDeletePending ? (
                <div className="flex items-center gap-1.5 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 px-2.5 py-1.5 rounded-lg">
                  <span className="text-[11px] font-semibold text-rose-800 dark:text-rose-200">Confirm permanent delete?</span>
                  <button
                    type="button"
                    onClick={handleConfirmDeleteCase}
                    disabled={isDeleting}
                    className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded text-[11px] font-semibold disabled:opacity-50"
                  >
                    {isDeleting ? 'Deleting...' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeletePending(false)}
                    disabled={isDeleting}
                    className="px-2 py-1 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded text-[11px] font-medium"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleRequestDeleteCase}
                  disabled={isDeleting}
                  className="px-3 py-2 border border-rose-200 dark:border-rose-800/60 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 rounded-xl text-xs font-medium transition-colors flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                  <span>{isDeleting ? 'Deleting...' : 'Delete Case'}</span>
                </button>
              )}

              <div className="flex items-center gap-2 sm:gap-3">
                <button
                  type="button"
                  onClick={() => {
                    if (activeCase) {
                      setEditForm(buildEditFormFromCase(activeCase));
                    }
                    setEditError(null);
                    setIsEditing(false);
                  }}
                  className="px-4 py-2 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-xl font-medium transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingEdit}
                  className="px-5 py-2 bg-slate-900 dark:bg-amber-500 hover:bg-slate-800 dark:hover:bg-amber-400 text-white dark:text-slate-950 rounded-xl font-medium shadow-xs transition-colors flex items-center gap-2 disabled:opacity-60"
                >
                  <Save className="w-4 h-4 text-amber-400 dark:text-slate-950" />
                  <span>{isSavingEdit ? 'Saving to Supabase...' : 'Save changes'}</span>
                </button>
              </div>
            </div>
          </form>
        ) : (
          <>
            {/* Navigation Tabs */}
            <div className="px-5 pt-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 sm:gap-4 overflow-x-auto">
                {[
                  { id: 'overview', label: 'Matter Overview' },
                  { id: 'notes', label: `Progressive Trail (${(selectedCase.progressiveNotes || []).length})` },
                  { id: 'movement', label: `File Movement (${(selectedCase.fileMovementHistory || []).length})` },
                  { id: 'hearings', label: `Hearings (${caseHearings.length})` },
                  { id: 'documents', label: `Documents (${caseDocs.length})` },
                  ...(isUserAdmin(effectiveUserForEdit) && !isKampalaAdminScoped && userPermissions?.canEditCases
                    ? [{ id: 'transfer', label: 'Branch Transfer' }]
                    : []),
                ].map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id as any)}
                    className={`pb-2.5 px-1 text-xs font-medium border-b-2 transition-colors whitespace-nowrap tabular-nums ${
                      activeTab === tab.id
                        ? 'border-slate-900 dark:border-amber-400 text-slate-900 dark:text-slate-100 font-bold'
                        : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5 pb-2">
                <button
                  type="button"
                  disabled={!canAddNotesToCase}
                  onClick={() => {
                    if (!canAddNotesToCase) return;
                    setActiveTab('notes');
                    setIsAddingNote(true);
                  }}
                  className="text-xs px-2.5 py-1 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 rounded-lg font-medium transition-colors flex items-center gap-1 disabled:opacity-45 disabled:cursor-not-allowed"
                  title={canAddNotesToCase ? 'Add progressive note to continuous case trail' : 'View-Only: Disabled outside your assigned branch'}
                >
                  <StickyNote className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>+ Note</span>
                </button>
                {!isManagingPartnerRole && (
                  <>
                    <button
                      type="button"
                      disabled={!canModifyThisCase}
                      onClick={() => {
                        if (!canModifyThisCase) return;
                        setActiveTab('movement');
                        setIsRecordingMovement(true);
                      }}
                      className="text-xs px-2.5 py-1 bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 rounded-lg font-medium transition-colors flex items-center gap-1 disabled:opacity-45 disabled:cursor-not-allowed"
                      title={canModifyThisCase ? 'Record physical file transfer / movement' : 'View-Only: Disabled outside your assigned branch'}
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                      <span>+ Move File</span>
                    </button>
                    <button
                      type="button"
                      disabled={!canModifyThisCase}
                      onClick={() => {
                        if (!canModifyThisCase) return;
                        setIsSchedulingHearing(true);
                      }}
                      title={canModifyThisCase ? 'Schedule Hearing' : 'View-Only: Disabled outside your assigned branch'}
                      className="text-xs px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg font-medium transition-colors flex items-center gap-1 disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <Calendar className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
                      <span>Schedule Hearing</span>
                    </button>
                    <button
                      type="button"
                      disabled={!canModifyThisCase}
                      onClick={() => {
                        if (!canModifyThisCase) return;
                        setIsUploadingDoc(true);
                      }}
                      title={canModifyThisCase ? 'Upload File' : 'View-Only: Disabled outside your assigned branch'}
                      className="text-xs px-2.5 py-1 bg-slate-900 dark:bg-amber-500 hover:bg-slate-800 dark:hover:bg-amber-400 text-white dark:text-slate-950 rounded-lg font-medium transition-colors flex items-center gap-1 disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload File</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Tab Content */}
            <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-3 text-sm leading-snug">
              {activeTab === 'overview' && (
                <div className="space-y-3">
                  {/* Card: Suit No. */}
                  <div className="border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 bg-white dark:bg-slate-900 shadow-xs space-y-2">
                    <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                      <div>
                        <div className="flex items-center gap-2 text-[#1D2D3E] dark:text-[#EAECEE] font-bold text-sm uppercase tracking-wider">
                          <Gavel className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                          <span>Suit No.</span>
                        </div>
                        <p className="text-sm text-[#556B82] dark:text-[#8A9DB2] mt-0.5 leading-snug">
                          Unique identifier assigned by the court registry
                        </p>
                      </div>
                      <span className="text-xs bg-slate-100 dark:bg-slate-800 text-[#556B82] dark:text-[#8A9DB2] font-medium px-2.5 py-0.5 rounded-full">
                        Court Registry Assigned
                      </span>
                    </div>

                    <div className="pt-0.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        {selectedCase.suit_no ? (
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono tabular-nums font-bold text-sm text-[#1D2D3E] dark:text-[#EAECEE] bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-0.5 rounded-lg tracking-wider">
                              {selectedCase.suit_no}
                            </span>
                            <span className="text-sm text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 px-2.5 py-0.5 rounded-full font-medium flex items-center gap-1 leading-tight">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              Official Registry Identifier
                            </span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 text-[#556B82] dark:text-[#8A9DB2] italic text-sm py-0.5">
                            <span className="inline-block w-2 h-2 rounded-full bg-amber-400"></span>
                            <span>Not yet assigned by registry</span>
                          </div>
                        )}
                      </div>

                      <div className="text-sm text-[#556B82] dark:text-[#8A9DB2]">
                        Registry: <span className="text-[#1D2D3E] dark:text-[#EAECEE] font-medium">{selectedCase.court || 'High Court of Uganda'}</span>
                      </div>
                    </div>
                  </div>

                  {/* Card 1: Case details */}
                  <div className="border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 bg-white dark:bg-slate-900 shadow-xs space-y-2.5">
                    <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                      <div className="flex items-center gap-2 text-[#1D2D3E] dark:text-[#EAECEE] font-bold text-sm uppercase tracking-wider">
                        <Scale className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                        <span>Case details</span>
                      </div>
                      <span className="text-xs bg-slate-100 dark:bg-slate-800 text-[#556B82] dark:text-[#8A9DB2] px-2.5 py-0.5 rounded-full font-mono">
                        {selectedCase.case_type || selectedCase.division}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-x-3 gap-y-2 pt-0.5">
                      {/* 1. Branch */}
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('branch', 'Branch').label}</span>
                        <span className="text-sm font-medium text-blue-700 dark:text-blue-400 leading-snug">{selectedCase.branch || selectedCase.branchName}</span>
                      </div>

                      {/* 2. MK Case No. */}
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('caseNumber', 'MK Case No.').label}</span>
                        {selectedCase.case_number || selectedCase.suitNumber ? (
                          <span className="text-sm font-mono tabular-nums font-medium text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">
                            {selectedCase.case_number || selectedCase.suitNumber}
                          </span>
                        ) : (
                          <span className="text-[#556B82] dark:text-[#8A9DB2] italic text-sm font-sans leading-snug">No MK file number</span>
                        )}
                      </div>

                      {/* Suit No. */}
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">Suit No.</span>
                        {selectedCase.suit_no ? (
                          <span className="text-sm font-mono tabular-nums font-medium text-blue-900 dark:text-blue-200 bg-blue-50 dark:bg-blue-950/50 px-2 py-0.5 rounded-full border border-blue-200 dark:border-blue-800/60 leading-tight inline-block">
                            {selectedCase.suit_no}
                          </span>
                        ) : (
                          <span className="text-[#556B82] dark:text-[#8A9DB2] italic text-sm font-sans leading-snug">Not yet assigned by registry</span>
                        )}
                      </div>

                      {/* 3. Client Full Name/Entity */}
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('clientName', 'Client Full Name / Entity').label}</span>
                        <span className="text-sm font-medium text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">{selectedCase.client || selectedCase.clientName}</span>
                      </div>

                      {/* 4. Case Title */}
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('title', 'Case Title').label}</span>
                        <span className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">{selectedCase.title}</span>
                      </div>

                      {/* 5. Nature of case */}
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('caseType', 'Nature of case').label}</span>
                        <span className="text-sm font-medium text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">{selectedCase.case_type || selectedCase.division || 'General'}</span>
                      </div>

                      {/* 6. Status */}
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('status', 'Status').label}</span>
                        {canModifyThisCase ? (
                          <div className="space-y-1.5">
                            <select
                              value={selectedCase.status || 'Active'}
                              disabled={isUpdatingStatus}
                              onChange={(e) => handleQuickStatusChange(e.target.value)}
                              aria-label="Update case status"
                              className="mt-0.5 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-0.5 text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-blue-600 disabled:opacity-50 leading-tight"
                            >
                              {CASE_STATUSES.map((s) => (
                                <option key={s.value} value={s.value}>
                                  {s.label}
                                </option>
                              ))}
                            </select>
                            {String(selectedCase.status || '').trim().toLowerCase() === 'closed' && (
                              <div>
                                <select
                                  value={selectedCase.closure_reason || ''}
                                  disabled={isUpdatingStatus}
                                  onChange={(e) => handleQuickClosureReasonChange(e.target.value)}
                                  aria-label="Update case closure type"
                                  className="bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-0.5 text-xs font-medium text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-blue-600 disabled:opacity-50 leading-tight"
                                >
                                  <option value="">Select closure type...</option>
                                  {CASE_CLOSURE_REASONS.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="mt-0.5 space-y-1">
                            <StatusBadge status={selectedCase.status || 'Active'} size="sm" className="text-sm" />
                            {String(selectedCase.status || '').trim().toLowerCase() === 'closed' && selectedCase.closure_reason && (
                              <span className="block text-xs font-medium text-[#556B82] dark:text-[#8A9DB2]">
                                {selectedCase.closure_reason}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {/* 7. Date of instructions */}
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('dateOfInstructions', 'Date of instructions').label}</span>
                        <span className="text-sm text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums leading-snug">{selectedCase.date_of_instructions || selectedCase.filingDate || '—'}</span>
                      </div>

                      {/* 8. Hearing date */}
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('nextHearingDate', 'Hearing date').label}</span>
                        <span className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums leading-snug">{selectedCase.hearing_date || selectedCase.nextHearingDate || 'Not set'}</span>
                      </div>

                      {/* 9. Court */}
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('court', 'Court').label}</span>
                        <span className="text-sm text-[#556B82] dark:text-[#8A9DB2] leading-snug">{selectedCase.court || '—'}</span>
                      </div>

                      {/* 10. District */}
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('district', 'District').label}</span>
                        <span className="text-sm text-[#556B82] dark:text-[#8A9DB2] leading-snug">{selectedCase.district || selectedCase.courtStation || '—'}</span>
                      </div>
                    </div>
                  </div>

                  {/* Card 2: Client & file */}
                  <div className="border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 bg-white dark:bg-slate-900 shadow-xs space-y-2.5">
                    <div className="flex items-center gap-2 text-[#1D2D3E] dark:text-[#EAECEE] font-bold border-b border-slate-100 dark:border-slate-800 pb-2 text-sm uppercase tracking-wider">
                      <FolderOpen className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                      <span>Client & file</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-0.5">
                      {(() => {
                        const persons = extractCaseAdvocateNames(selectedCase);
                        return (
                          <div className={persons.length > 2 ? 'sm:col-span-3' : undefined}>
                            <div className="flex items-center gap-1.5 mb-1">
                              <span className="text-[#556B82] dark:text-[#8A9DB2] text-xs font-medium uppercase tracking-wide leading-tight">
                                {getField('personInConduct', 'Person(s) in conduct').label}
                              </span>
                              {persons.length > 1 && (
                                <span className="text-xs font-semibold text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                                  ({persons.length} advocates)
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {persons.length === 0 ? (
                                <span className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">—</span>
                              ) : (
                                persons.map((p: string, idx: number) => (
                                  <span
                                    key={`${p}-${idx}`}
                                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-sm leading-tight font-medium border ${
                                      idx === 0
                                        ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
                                        : 'bg-slate-50 dark:bg-slate-800 text-[#1D2D3E] dark:text-[#EAECEE] border-slate-200 dark:border-slate-700'
                                    }`}
                                  >
                                    <User className={`w-3.5 h-3.5 shrink-0 ${idx === 0 ? 'text-blue-600 dark:text-blue-400' : 'text-[#556B82] dark:text-[#8A9DB2]'}`} />
                                    <span>{p}</span>
                                    {idx === 0 && (
                                      <span className="text-[10px] bg-blue-200 dark:bg-blue-900 text-blue-900 dark:text-blue-200 font-bold px-1.5 rounded-full ml-0.5">
                                        Lead
                                      </span>
                                    )}
                                  </span>
                                ))
                              )}
                            </div>
                          </div>
                        );
                      })()}

                      {/* Enriched Physical File Custody block */}
                      <div className="bg-slate-50 dark:bg-slate-800/60 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80 space-y-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-[#556B82] dark:text-[#8A9DB2] font-semibold text-xs uppercase flex items-center gap-1 leading-tight">
                            <MapPin className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                            {getField('fileLocation', 'Location of physical file').label}
                          </span>
                          <span
                            className={`text-xs font-medium px-2 py-0.5 rounded-full border shrink-0 ${
                              selectedCase.fileMovementHistory?.[0]?.status
                                ? 'bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
                                : 'bg-slate-100 dark:bg-slate-800 text-[#556B82] dark:text-[#8A9DB2] border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            {selectedCase.fileMovementHistory?.[0]?.status || 'No movements logged'}
                          </span>
                        </div>
                        <div className="font-mono font-medium text-[#1D2D3E] dark:text-[#EAECEE] text-sm leading-snug">
                          {selectedCase.file_location || (selectedCase as any).physical_file_location || 'Not recorded'}
                        </div>
                        <div className="text-sm leading-tight text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                          {selectedCase.fileMovementHistory?.[0]
                            ? `Last moved: ${new Date(selectedCase.fileMovementHistory[0].timestamp).toLocaleDateString()} (${selectedCase.fileMovementHistory[0].movedBy})`
                            : '0 movements logged'}
                        </div>
                        <div className="pt-1.5 border-t border-slate-200 dark:border-slate-700 flex items-center gap-1.5">
                          {canModifyThisCase && (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveTab('movement');
                                setIsRecordingMovement(true);
                              }}
                              className="text-xs px-2 py-0.5 bg-[#0070F2] hover:bg-[#0057D2] text-white rounded-[4px] font-semibold transition-colors flex items-center gap-1"
                            >
                              <ArrowRightLeft className="w-2.5 h-2.5" />
                              <span>Log Movement</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setActiveTab('movement')}
                            className="text-xs px-2 py-0.5 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[#1D2D3E] dark:text-[#EAECEE] border border-slate-300 dark:border-slate-700 rounded-md font-medium transition-colors flex items-center gap-1"
                          >
                            <History className="w-2.5 h-2.5 text-[#556B82] dark:text-[#8A9DB2]" />
                            <span>History ({(selectedCase.fileMovementHistory || []).length})</span>
                          </button>
                        </div>
                      </div>

                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('target', 'Target').label}</span>
                        <span className="text-sm text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">{selectedCase.target || 'Obtain final decree with costs.'}</span>
                      </div>
                    </div>
                  </div>

                  {/* Card 3: Matter details & Continuous Notes Trail */}
                  <div className="border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 bg-white dark:bg-slate-900 shadow-xs space-y-2.5">
                    <div className="flex items-center gap-2 text-[#1D2D3E] dark:text-[#EAECEE] font-bold border-b border-slate-100 dark:border-slate-800 pb-2 text-sm uppercase tracking-wider">
                      <FileText className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                      <span>Matter details & Progressive Tracking</span>
                    </div>

                    <div className="space-y-2.5 pt-0.5">
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide mb-0.5">{getField('subjectMatter', 'Subject matter').label}</span>
                        <p className="text-sm text-[#1D2D3E] dark:text-[#EAECEE] leading-snug bg-slate-50 dark:bg-slate-800/60 p-2.5 rounded-lg border border-slate-100 dark:border-slate-800">
                          {selectedCase.subject_matter || selectedCase.briefSummary}
                        </p>
                      </div>

                      {selectedCase.notes && (
                        <div>
                          <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide mb-0.5">{getField('notes', 'Notes').label}</span>
                          <p className="text-sm text-[#556B82] dark:text-[#8A9DB2] leading-snug bg-slate-50 dark:bg-slate-800/60 p-2.5 rounded-lg border border-slate-100 dark:border-slate-800">
                            {selectedCase.notes}
                          </p>
                        </div>
                      )}

                      {/* Continuous Progressive Notes Trail Snapshot */}
                      <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800">
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-1.5">
                            <StickyNote className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                            <span className="text-[#1D2D3E] dark:text-[#EAECEE] font-bold text-sm uppercase tracking-wider">
                              Continuous Progressive Notes Trail
                            </span>
                            <span className="text-xs bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-mono tabular-nums font-bold px-2 py-0.5 rounded-full border border-indigo-200 dark:border-indigo-800/60">
                              {(selectedCase.progressiveNotes || []).length} recorded
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setActiveTab('notes')}
                            className="text-sm text-blue-700 dark:text-blue-400 hover:text-blue-900 dark:hover:text-blue-300 font-medium hover:underline flex items-center gap-1"
                          >
                            <span>Open Full Notes Trail</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>

                        {/* Quick Add Note Form */}
                        {canAddNotesToCase && (
                          <form onSubmit={handleQuickNoteSubmit} className="mb-2.5 bg-slate-50 dark:bg-slate-800/60 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm text-[#556B82] dark:text-[#8A9DB2] font-medium">Quick progressive update:</span>
                              <select
                                value={quickNoteCategory}
                                onChange={(e) => setQuickNoteCategory(e.target.value as any)}
                                className="bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-xs px-2 py-0.5 font-medium text-[#1D2D3E] dark:text-[#EAECEE]"
                              >
                                <option value="Court Milestone">Court Milestone</option>
                                <option value="Client Communication">Client Communication</option>
                                <option value="Strategy">Strategy</option>
                                <option value="Registry & Filing">Registry & Filing</option>
                                <option value="Settlement / Recovery">Settlement / Recovery</option>
                                <option value="General">General</option>
                              </select>
                            </div>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={quickNoteContent}
                                onChange={(e) => setQuickNoteContent(e.target.value)}
                                placeholder="Type brief progressive tracking note (e.g. Ruling delivered, witness summoned, client deposited fee)..."
                                className="flex-1 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-sm text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-blue-600"
                              />
                              <button
                                type="submit"
                                disabled={!quickNoteContent.trim() || isSubmittingTrail}
                                className="px-3 py-1 bg-slate-900 dark:bg-amber-500 hover:bg-slate-800 dark:hover:bg-amber-400 disabled:opacity-50 text-white dark:text-slate-950 rounded-lg text-sm font-medium flex items-center gap-1"
                              >
                                <Send className="w-3.5 h-3.5" />
                                <span>{isSubmittingTrail ? 'Saving...' : 'Add'}</span>
                              </button>
                            </div>
                          </form>
                        )}

                        {/* Recent Notes Preview */}
                        {(!selectedCase.progressiveNotes || selectedCase.progressiveNotes.length === 0) ? (
                          <div className="text-[#556B82] dark:text-[#8A9DB2] italic text-sm py-0.5 leading-snug">
                            No progressive notes added yet. Use the quick entry above or open the notes trail.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {selectedCase.progressiveNotes.slice(0, 3).map((note: ProgressiveNote) => (
                              <div key={note.id} className="bg-slate-50/80 dark:bg-slate-800/60 p-2.5 rounded-xl border border-slate-100 dark:border-slate-800 space-y-1">
                                <div className="flex items-center justify-between text-sm">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                                      note.category === 'Court Milestone' ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300' :
                                      note.category === 'Client Communication' ? 'bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0070F2] dark:text-[#4DB1FF]' :
                                      note.category === 'Strategy' ? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300' :
                                      note.category === 'Settlement / Recovery' ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300' :
                                      'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                                    }`}>
                                      {note.category}
                                    </span>
                                    <span className="font-medium text-[#1D2D3E] dark:text-[#EAECEE]">{note.author}</span>
                                    {note.authorRole && <span className="text-[#556B82] dark:text-[#8A9DB2] text-xs">({note.authorRole})</span>}
                                  </div>
                                  <span className="text-[#556B82] dark:text-[#8A9DB2] text-xs tabular-nums">{new Date(note.timestamp).toLocaleDateString()}</span>
                                </div>
                                <p className="text-[#556B82] dark:text-[#8A9DB2] text-sm line-clamp-2 leading-snug">
                                  {note.content}
                                </p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Card 4: Closure & billing */}
                  <div className="border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 bg-white dark:bg-slate-900 shadow-xs space-y-2.5">
                    <div className="text-[#1D2D3E] dark:text-[#EAECEE] font-bold border-b border-slate-100 dark:border-slate-800 pb-2 text-sm uppercase tracking-wider">
                      <span>Closure & billing</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 pt-0.5">
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('yearOfClosure', 'Year of closure').label}</span>
                        <span className="text-sm font-mono tabular-nums text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">{selectedCase.year_of_closure || '— (Active)'}</span>
                      </div>
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('billingStatus', 'Billing status').label}</span>
                        <span className="text-sm text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">{selectedCase.billing_status || 'Retainer Account'}</span>
                      </div>
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">{getField('paymentStatus', 'Payment status').label}</span>
                        <span className="text-sm text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">{selectedCase.payment_status || 'Regular / Active'}</span>
                      </div>
                      <div>
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide leading-tight">Claim UGX</span>
                        <span className="text-sm font-mono tabular-nums font-medium text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">UGX {selectedCase.claimValueUGX ? selectedCase.claimValueUGX.toLocaleString() : '—'}</span>
                      </div>
                    </div>

                    {selectedCase.verdict && (
                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                        <span className="text-[#556B82] dark:text-[#8A9DB2] block text-xs font-medium uppercase tracking-wide mb-0.5">{getField('verdict', 'Verdict').label}</span>
                        <p className="text-sm text-[#1D2D3E] dark:text-emerald-200 leading-snug bg-emerald-50/50 dark:bg-emerald-950/30 p-2.5 rounded-lg border border-emerald-100 dark:border-emerald-800/50">
                          {selectedCase.verdict}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Continuous Notes Trail Tab */}
              {activeTab === 'notes' && (
                <div className="space-y-4">
                  {/* Top Header / Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-indigo-50/70 dark:bg-indigo-950/30 p-4 rounded-2xl border border-indigo-100 dark:border-indigo-900/50">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <StickyNote className="w-4 h-4 text-indigo-700 dark:text-indigo-400" />
                        <span className="font-bold text-indigo-950 dark:text-indigo-100 text-sm">Continuous Notes Trail</span>
                        <span className="bg-indigo-200/80 dark:bg-indigo-900/60 text-indigo-900 dark:text-indigo-200 font-mono tabular-nums font-bold text-[10px] px-2.5 py-0.5 rounded-full">
                          {(selectedCase.progressiveNotes || []).length} Progressive Entries
                        </span>
                      </div>
                      <p className="text-[11px] text-indigo-800 dark:text-indigo-300">
                        Centralized progressive tracking trail for court milestones, client instructions, legal strategies, and case developments.
                      </p>
                    </div>

                    {canAddNotesToCase && (
                      <button
                        type="button"
                        onClick={() => setIsAddingNote(!isAddingNote)}
                        className="px-3 py-1.5 bg-indigo-700 hover:bg-indigo-800 text-white rounded-lg font-medium text-xs shadow-xs transition-colors flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{isAddingNote ? 'Close Form' : 'Add Progressive Note'}</span>
                      </button>
                    )}
                  </div>

                  {/* Add Progressive Note Form */}
                  {isAddingNote && (
                    <form onSubmit={handleProgressiveNoteSubmit} className="p-4 bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800/60 rounded-xl shadow-xs space-y-3">
                      <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                        <span className="font-bold text-slate-900 dark:text-slate-100 text-xs flex items-center gap-1.5">
                          <Plus className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                          Record New Progressive Note
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          Posting as: <strong className="text-slate-800 dark:text-slate-200">{currentUser?.name || 'System User'}</strong> ({resolveRoleDisplayTitle(currentUser?.role, currentUser?.roleTitle, currentUser?.roleId)})
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1 text-[11px]">Note Category *</label>
                          <select
                            value={noteCategory}
                            onChange={(e) => setNoteCategory(e.target.value as any)}
                            className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-600 font-medium"
                          >
                            <option value="Court Milestone">Court Milestone (Rulings, Mentions, Hearings)</option>
                            <option value="Client Communication">Client Communication (Calls, Instructions, Meetings)</option>
                            <option value="Strategy">Strategy (Pleadings, Evidence, Trial Tactics)</option>
                            <option value="Registry & Filing">Registry & Filing (Service of Process, Chamber Filings)</option>
                            <option value="Settlement / Recovery">Settlement / Recovery (Negotiations, Partial Payments)</option>
                            <option value="General">General Note / Case File Diary</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1 text-[11px]">Author Stamp</label>
                          <input
                            type="text"
                            disabled
                            value={`${currentUser?.name || 'System User'} — ${currentUser?.branchName || 'MK Advocates'}`}
                            className="w-full bg-slate-100 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-600 dark:text-slate-400 cursor-not-allowed"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1 text-[11px]">Continuous Note Content *</label>
                        <textarea
                          required
                          rows={4}
                          value={noteContent}
                          onChange={(e) => setNoteContent(e.target.value)}
                          placeholder="Document continuous progressive update e.g.: Presiding Judge delivered ruling on preliminary objection; directed plaintiff to file witness statements within 14 days. Client advised via email..."
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg p-2.5 text-xs text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:border-indigo-600 leading-relaxed"
                        />
                      </div>

                      <div className="flex items-center justify-end gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                        <button
                          type="button"
                          onClick={() => {
                            setIsAddingNote(false);
                            setNoteContent('');
                          }}
                          className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-lg text-xs transition-colors"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={!noteContent.trim()}
                          className="px-4 py-1.5 bg-indigo-700 hover:bg-indigo-800 disabled:opacity-50 text-white rounded-lg text-xs font-medium shadow-xs transition-colors flex items-center gap-1.5"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>Save Note to Progressive Trail</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Filter & Search Bar */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pb-1">
                    {/* Category Filter Chips */}
                    <div className="flex items-center gap-1.5 overflow-x-auto py-0.5">
                      {[
                        { id: 'all', label: 'All Categories' },
                        { id: 'Court Milestone', label: 'Milestones' },
                        { id: 'Client Communication', label: 'Client' },
                        { id: 'Strategy', label: 'Strategy' },
                        { id: 'Registry & Filing', label: 'Registry' },
                        { id: 'Settlement / Recovery', label: 'Settlement' },
                        { id: 'General', label: 'General' },
                      ].map((chip) => (
                        <button
                          key={chip.id}
                          type="button"
                          onClick={() => setSelectedNoteFilter(chip.id)}
                          className={`text-[11px] px-2.5 py-1 rounded-[4px] whitespace-nowrap font-semibold transition-colors border ${
                            selectedNoteFilter === chip.id
                              ? 'bg-[#0070F2] text-white border-[#0070F2]'
                              : 'bg-white dark:bg-[#1D232A] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-[#556B82] dark:text-[#8A9DB2] border-[#D9DFE6] dark:border-[#2E3742]'
                          }`}
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>

                    {/* Search Input */}
                    <div className="relative min-w-[200px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={noteSearch}
                        onChange={(e) => setNoteSearch(e.target.value)}
                        placeholder="Search notes trail..."
                        className="w-full pl-8 pr-3 py-1 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-600"
                      />
                    </div>
                  </div>

                  {/* Notes Feed */}
                  {(() => {
                    const allNotes: ProgressiveNote[] = selectedCase.progressiveNotes || [];
                    const filtered = allNotes.filter((note: ProgressiveNote) => {
                      const matchesCategory = selectedNoteFilter === 'all' || note.category === selectedNoteFilter;
                      const matchesSearch =
                        !noteSearch.trim() ||
                        note.content.toLowerCase().includes(noteSearch.toLowerCase()) ||
                        note.author.toLowerCase().includes(noteSearch.toLowerCase()) ||
                        note.category.toLowerCase().includes(noteSearch.toLowerCase());
                      return matchesCategory && matchesSearch;
                    });

                    if (filtered.length === 0) {
                      return (
                        <div className="p-8 text-center bg-slate-50 dark:bg-slate-800/40 border border-dashed border-slate-200 dark:border-slate-700 rounded-xl space-y-2">
                          <StickyNote className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                          <div className="font-medium text-slate-600 dark:text-slate-300 text-xs">
                            {noteSearch || selectedNoteFilter !== 'all'
                              ? 'No progressive notes match your filter or search query.'
                              : 'No continuous progressive notes recorded yet for this matter.'}
                          </div>
                          <p className="text-[11px] text-slate-400 max-w-md mx-auto">
                            Progressive tracking lets advocates capture quick updates, client instructions, witness briefings, or court rulings on the go.
                          </p>
                          {canAddNotesToCase && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedNoteFilter('all');
                                setNoteSearch('');
                                setIsAddingNote(true);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0070F2] hover:bg-[#0057D2] text-white rounded-md text-xs font-semibold transition-colors"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>Add First Progressive Note</span>
                            </button>
                          )}
                        </div>
                      );
                    }

                    return (
                      <div className="relative pl-6 space-y-3 before:absolute before:left-2.5 before:top-2 before:bottom-2 before:w-0.5 before:bg-slate-200 dark:before:bg-slate-700">
                        {filtered.map((note: ProgressiveNote) => {
                          const categoryStyles: Record<string, { bg: string; text: string; border: string; dot: string }> = {
                            'Court Milestone': { bg: 'bg-amber-50 dark:bg-amber-950/50', text: 'text-amber-800 dark:text-amber-300', border: 'border-amber-200 dark:border-amber-800/60', dot: 'bg-amber-500' },
                            'Client Communication': { bg: 'bg-[#EBF5FF] dark:bg-[#0070F2]/20', text: 'text-[#0070F2] dark:text-[#4DB1FF]', border: 'border-[#B3D7FF] dark:border-[#0070F2]/40', dot: 'bg-[#0070F2]' },
                            'Strategy': { bg: 'bg-indigo-50 dark:bg-indigo-950/50', text: 'text-indigo-800 dark:text-indigo-300', border: 'border-indigo-200 dark:border-indigo-800/60', dot: 'bg-indigo-500' },
                            'Registry & Filing': { bg: 'bg-slate-100 dark:bg-slate-800', text: 'text-slate-800 dark:text-slate-300', border: 'border-slate-300 dark:border-slate-700', dot: 'bg-slate-600' },
                            'Settlement / Recovery': { bg: 'bg-emerald-50 dark:bg-emerald-950/50', text: 'text-emerald-800 dark:text-emerald-300', border: 'border-emerald-200 dark:border-emerald-800/60', dot: 'bg-emerald-500' },
                            'General': { bg: 'bg-blue-50 dark:bg-blue-950/50', text: 'text-blue-800 dark:text-blue-300', border: 'border-blue-200 dark:border-blue-800/60', dot: 'bg-blue-500' },
                          };
                          const style = categoryStyles[note.category] || categoryStyles['General'];

                          return (
                            <div key={note.id} className="relative group">
                              {/* Dot on timeline */}
                              <div
                                className={`absolute -left-6 top-3 w-3 h-3 rounded-full border-2 border-white dark:border-slate-900 shadow-xs ${style.dot}`}
                              />

                              <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl p-3.5 shadow-2xs hover:border-slate-300 dark:hover:border-slate-700 transition-colors space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                                  <div className="flex items-center gap-2">
                                    <span className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-full border ${style.bg} ${style.text} ${style.border}`}>
                                      {note.category}
                                    </span>
                                    <span className="font-semibold text-slate-900 dark:text-slate-100">{note.author}</span>
                                    {note.authorRole && (
                                      <span className="text-[10px] text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded-full">
                                        {note.authorRole}
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-2">
                                    <span className="text-[10px] text-slate-400 font-mono tabular-nums">
                                      {new Date(note.timestamp).toLocaleString(undefined, {
                                        year: 'numeric',
                                        month: 'short',
                                        day: 'numeric',
                                        hour: '2-digit',
                                        minute: '2-digit',
                                      })}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleCopyNote(note.id, note.content)}
                                      className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors"
                                      title="Copy note text"
                                    >
                                      {copiedNoteId === note.id ? (
                                        <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                      ) : (
                                        <Copy className="w-3 h-3" />
                                      )}
                                    </button>
                                  </div>
                                </div>

                                <p className="text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">
                                  {note.content}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* File Movement History Tab */}
              {activeTab === 'movement' && (
                <div className="space-y-4">
                  {/* Top Custody Summary Card */}
                  <div className="bg-gradient-to-r from-amber-50 to-orange-50 dark:from-amber-950/30 dark:to-orange-950/20 border border-amber-200 dark:border-amber-800/60 rounded-2xl p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <MapPin className="w-4 h-4 text-amber-700 dark:text-amber-400" />
                          <span className="font-bold text-amber-950 dark:text-amber-100 text-sm">Physical File Custody & Movement History</span>
                        </div>
                        <p className="text-[11px] text-amber-800 dark:text-amber-300">
                          Complete chain-of-custody tracking for this physical matter folder across firm registries, advocate chambers, and court halls.
                        </p>
                      </div>

                      {canModifyThisCase && (
                        <button
                          type="button"
                          onClick={() => setIsRecordingMovement(!isRecordingMovement)}
                          className="px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white rounded-lg font-medium text-xs shadow-xs transition-colors flex items-center gap-1.5"
                        >
                          <ArrowRightLeft className="w-3.5 h-3.5" />
                          <span>{isRecordingMovement ? 'Close Form' : 'Record File Movement'}</span>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-amber-200/60 dark:border-amber-800/50 text-xs">
                      <div className="bg-white/80 dark:bg-slate-900/80 p-2.5 rounded-xl border border-amber-200/80 dark:border-amber-800/60">
                        <span className="text-[10px] uppercase text-amber-700 dark:text-amber-400 font-bold block">Current Location</span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100 truncate block mt-0.5">
                          {selectedCase.file_location || (selectedCase as any).physical_file_location || 'Not recorded'}
                        </span>
                      </div>

                      <div className="bg-white/80 dark:bg-slate-900/80 p-2.5 rounded-xl border border-amber-200/80 dark:border-amber-800/60">
                        <span className="text-[10px] uppercase text-amber-700 dark:text-amber-400 font-bold block">Status</span>
                        <span
                          className={`inline-block mt-0.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                            selectedCase.fileMovementHistory?.[0]?.status
                              ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-800/60'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          {selectedCase.fileMovementHistory?.[0]?.status || 'No movements logged'}
                        </span>
                      </div>

                      <div className="bg-white/80 dark:bg-slate-900/80 p-2.5 rounded-xl border border-amber-200/80 dark:border-amber-800/60">
                        <span className="text-[10px] uppercase text-amber-700 dark:text-amber-400 font-bold block">Total Movements</span>
                        <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 text-sm block mt-0.5">
                          {(selectedCase.fileMovementHistory || []).length} Recorded
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Record File Movement Form */}
                  {isRecordingMovement && (
                    <form onSubmit={handleMovementSubmit} className="p-4 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800/60 rounded-xl shadow-xs space-y-3.5">
                      <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                        <span className="font-bold text-slate-900 dark:text-slate-100 text-xs flex items-center gap-1.5">
                          <ArrowRightLeft className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                          Log Physical File Movement
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          Logged by: <strong className="text-slate-800 dark:text-slate-200">{currentUser?.name || 'System User'}</strong>
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1 text-[11px]">From Location *</label>
                          <input
                            type="text"
                            required
                            value={fromLoc}
                            onChange={(e) => setFromLoc(e.target.value)}
                            placeholder="e.g. Central Registry - Cabinet 4"
                            className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-600"
                          />
                        </div>

                        <div>
                          <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1 text-[11px]">To Destination Location *</label>
                          <input
                            type="text"
                            required
                            value={toLoc}
                            onChange={(e) => setToLoc(e.target.value)}
                            placeholder="e.g. Counsel Office Desk / Court Registry"
                            className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-600"
                          />
                        </div>
                      </div>

                      {/* Quick Location Suggestion Chips */}
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-1">Quick destination suggestions:</span>
                        <div className="flex flex-wrap gap-1.5">
                          {[
                            `${selectedCase.branchName || 'Central'} Registry - Central Cabinet`,
                            `Counsel ${selectedCase.leadAdvocate || 'In Conduct'}'s Desk`,
                            `Court Registry / Chambers`,
                            `Managing Partner Chambers`,
                            `Branch Associate Review Desk`,
                            `Secure Archival Depository`,
                          ].map((loc) => (
                            <button
                              key={loc}
                              type="button"
                              onClick={() => setToLoc(loc)}
                              className="text-[10px] bg-slate-100 dark:bg-slate-800 hover:bg-amber-100 dark:hover:bg-amber-950/60 hover:text-amber-900 dark:hover:text-amber-200 text-slate-700 dark:text-slate-300 px-2 py-0.5 rounded-full transition-colors"
                            >
                              {loc}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1 text-[11px]">Movement Status *</label>
                          <select
                            value={movementStatus}
                            onChange={(e) => setMovementStatus(e.target.value as any)}
                            className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-600 font-medium"
                          >
                            <option value="At Registry">At Registry (In Cabinet/Shelf)</option>
                            <option value="With Advocate">With Advocate (Chambers/Study)</option>
                            <option value="In Court">In Court (Hearing/Trial Dispatch)</option>
                            <option value="In Transit">In Transit (Courier/Inter-Branch)</option>
                            <option value="Archived">Archived (Closed Matter Vault)</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1 text-[11px]">Moved / Dispatched By</label>
                          <input
                            type="text"
                            value={movedBy}
                            onChange={(e) => setMovedBy(e.target.value)}
                            className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-600"
                          />
                        </div>

                        <div>
                          <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1 text-[11px]">Received By</label>
                          <input
                            type="text"
                            value={receivedBy}
                            onChange={(e) => setReceivedBy(e.target.value)}
                            placeholder="e.g. Assigned Counsel / Clerk"
                            className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-600"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-slate-700 dark:text-slate-300 font-medium mb-1 text-[11px]">Reason / Purpose of Movement *</label>
                        <input
                          type="text"
                          required
                          value={movementReason}
                          onChange={(e) => setMovementReason(e.target.value)}
                          placeholder="e.g. Retrieved for trial preparation and witness cross-examination outline..."
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-600"
                        />
                      </div>

                      <div className="flex items-center justify-end gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                        <button
                          type="button"
                          onClick={() => {
                            setIsRecordingMovement(false);
                            setToLoc('');
                            setMovementReason('');
                          }}
                          className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-lg text-xs transition-colors"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={!toLoc.trim() || !movementReason.trim() || isSubmittingTrail}
                          className="px-4 py-1.5 bg-amber-700 hover:bg-amber-800 disabled:opacity-50 text-white rounded-lg text-xs font-medium shadow-xs transition-colors flex items-center gap-1.5"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>{isSubmittingTrail ? 'Saving...' : 'Confirm & Log Movement'}</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Movement History Ledger Timeline */}
                  {(() => {
                    const history: FileMovementRecord[] = selectedCase.fileMovementHistory || [];
                    if (history.length === 0) {
                      return (
                        <div className="p-8 text-center bg-slate-50 dark:bg-slate-800/40 border border-dashed border-slate-200 dark:border-slate-700 rounded-xl space-y-2">
                          <History className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                          <div className="font-medium text-slate-600 dark:text-slate-300 text-xs">No physical file movement recorded yet.</div>
                          <p className="text-[11px] text-slate-400 max-w-md mx-auto">
                            Log file checkouts, transfers to advocate desks, court hearing dispatches, or inter-branch couriers to maintain a full chain-of-custody.
                          </p>
                          {canModifyThisCase && (
                            <button
                              type="button"
                              onClick={() => {
                                setToLoc(`${selectedCase.branchName || 'Central'} Registry Cabinet`);
                                setMovementReason('Initial file indexing and intake into registry');
                                setIsRecordingMovement(true);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white rounded-lg text-xs font-medium transition-colors"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>Record First Movement</span>
                            </button>
                          )}
                        </div>
                      );
                    }

                    return (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between text-xs font-bold text-slate-900 dark:text-slate-100 border-b border-slate-200 dark:border-slate-800 pb-2">
                          <div className="flex items-center gap-1.5">
                            <History className="w-4 h-4 text-slate-600 dark:text-slate-400" />
                            <span>Chain of Custody Ledger</span>
                          </div>
                          <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 tabular-nums">
                            Showing all {history.length} physical transfers
                          </span>
                        </div>

                        <div className="relative pl-6 space-y-3.5 before:absolute before:left-2.5 before:top-2 before:bottom-2 before:w-0.5 before:bg-amber-200 dark:before:bg-amber-800/60">
                          {history.map((record: FileMovementRecord, idx: number) => {
                            const statusColor =
                              record.status === 'At Registry'
                                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                : record.status === 'With Advocate'
                                ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
                                : record.status === 'In Court'
                                ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                                : record.status === 'In Transit'
                                ? 'bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0070F2] dark:text-[#4DB1FF] border-[#B3D7FF] dark:border-[#0070F2]/40'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700';

                            return (
                              <div key={record.id} className="relative group">
                                {/* Dot on timeline */}
                                <div
                                  className={`absolute -left-6 top-3 w-3 h-3 rounded-full border-2 border-white dark:border-slate-900 shadow-xs ${
                                    idx === 0 ? 'bg-amber-600 ring-2 ring-amber-300 dark:ring-amber-700' : 'bg-slate-400'
                                  }`}
                                />

                                <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl p-3.5 shadow-2xs hover:border-slate-300 dark:hover:border-slate-700 transition-colors space-y-2">
                                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                                    <div className="flex items-center gap-2">
                                      <span className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-full border ${statusColor}`}>
                                        {record.status || 'Movement'}
                                      </span>
                                      {idx === 0 && (
                                        <span className="text-[9px] bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 font-bold px-2 py-0.5 rounded-full">
                                          Current Custody
                                        </span>
                                      )}
                                    </div>
                                    <span className="text-[10px] text-slate-400 font-mono tabular-nums">
                                      {new Date(record.timestamp).toLocaleString(undefined, {
                                        year: 'numeric',
                                        month: 'short',
                                        day: 'numeric',
                                        hour: '2-digit',
                                        minute: '2-digit',
                                      })}
                                    </span>
                                  </div>

                                  {/* Route */}
                                  <div className="flex items-center gap-2 py-1 text-xs">
                                    <div className="bg-slate-100 dark:bg-slate-800 px-2 py-1 rounded-lg text-slate-700 dark:text-slate-300 font-mono truncate max-w-[45%]">
                                      {record.fromLocation}
                                    </div>
                                    <ArrowRight className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                    <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 px-2 py-1 rounded-lg text-amber-950 dark:text-amber-200 font-mono font-medium truncate max-w-[45%]">
                                      {record.toLocation}
                                    </div>
                                  </div>

                                  {/* Reason */}
                                  <p className="text-slate-700 dark:text-slate-300 text-xs leading-relaxed bg-slate-50/80 dark:bg-slate-800/50 p-2 rounded-lg border border-slate-100 dark:border-slate-800">
                                    <strong className="text-slate-800 dark:text-slate-200">Reason: </strong>
                                    {record.reason}
                                  </p>

                                  {/* Handlers */}
                                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800">
                                    <div className="flex items-center gap-1">
                                      <User className="w-3 h-3 text-slate-400" />
                                      <span>Dispatched by: <strong className="text-slate-700 dark:text-slate-200">{record.movedBy}</strong></span>
                                    </div>
                                    {record.receivedBy && (
                                      <div className="flex items-center gap-1">
                                        <ShieldCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                        <span>Received by: <strong className="text-slate-700 dark:text-slate-200">{record.receivedBy}</strong></span>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Hearings Tab */}
              {activeTab === 'hearings' && (
                <div className="space-y-4">
                  {isSchedulingHearing && (
                    <form onSubmit={handleScheduleHearing} className="p-4 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 rounded-xl space-y-3">
                      <div className="font-bold text-slate-800 dark:text-slate-100 text-xs">Schedule New Court Hearing</div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-slate-600 dark:text-slate-300 mb-1">Hearing Date *</label>
                          <input
                            type="date"
                            required
                            value={newHearingDate}
                            onChange={(e) => setNewHearingDate(e.target.value)}
                            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-2.5 py-1.5 tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-slate-600 dark:text-slate-300 mb-1">Time</label>
                          <input
                            type="text"
                            value={newHearingTime}
                            onChange={(e) => setNewHearingTime(e.target.value)}
                            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-2.5 py-1.5 tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-slate-600 dark:text-slate-300 mb-1">Judge / Registrar</label>
                          <input
                            type="text"
                            value={newHearingJudge}
                            onChange={(e) => setNewHearingJudge(e.target.value)}
                            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-2.5 py-1.5"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-slate-600 dark:text-slate-300 mb-1">Hearing Purpose *</label>
                        <input
                          type="text"
                          required
                          value={newHearingPurpose}
                          onChange={(e) => setNewHearingPurpose(e.target.value)}
                          placeholder="e.g. Cross-examination of PW1"
                          className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-2.5 py-1.5"
                        />
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setIsSchedulingHearing(false)}
                          className="px-3 py-1 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="px-3 py-1 bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 rounded-lg font-medium"
                        >
                          Save Hearing
                        </button>
                      </div>
                    </form>
                  )}

                  {caseHearings.length === 0 ? (
                    <div className="text-center py-8 text-slate-400">
                      No hearings scheduled yet for this matter.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200/80 dark:border-slate-800 rounded-2xl overflow-hidden">
                      {caseHearings.map((h) => (
                        <div key={h.id} className="p-3.5 bg-white dark:bg-slate-900 flex items-center justify-between hover:bg-slate-50/70 dark:hover:bg-slate-800/50 transition-colors">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2 text-sm">
                              <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">{h.hearingDate}</span>
                              <span className="text-[#556B82] dark:text-[#8A9DB2] tabular-nums">at {h.hearingTime}</span>
                              <StatusBadge status={h.status || 'Scheduled'} size="xs" />
                            </div>
                            <div className="text-sm font-medium text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">{h.hearingPurpose}</div>
                            <div className="text-sm text-[#556B82] dark:text-[#8A9DB2] leading-snug">{h.courtName} · {h.presidingJudge}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Documents Tab */}
              {activeTab === 'documents' && (
                <div className="space-y-4">
                  {isUploadingDoc && (
                    <form onSubmit={handleDocumentSubmit} className="p-4 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 rounded-xl space-y-3">
                      <div className="font-bold text-slate-800 dark:text-slate-100 text-xs">Index New Court Document</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-slate-600 dark:text-slate-300 mb-1">Document Title *</label>
                          <input
                            type="text"
                            required
                            value={docTitle}
                            onChange={(e) => setDocTitle(e.target.value)}
                            placeholder="e.g. Plaint / Witness Statement of DW1"
                            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-2.5 py-1.5"
                          />
                        </div>
                        <div>
                          <label className="block text-slate-600 dark:text-slate-300 mb-1">Document Type</label>
                          <select
                            value={docType}
                            onChange={(e) => setDocType(e.target.value as any)}
                            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-2.5 py-1.5"
                          >
                            <option value="Plaint">Plaint</option>
                            <option value="Written Statement of Defense">Written Statement of Defense</option>
                            <option value="Affidavit">Affidavit</option>
                            <option value="Legal Submissions">Legal Submissions</option>
                            <option value="Court Order">Court Order</option>
                          </select>
                        </div>
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setIsUploadingDoc(false)}
                          className="px-3 py-1 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="px-3 py-1 bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 rounded-lg font-medium"
                        >
                          Upload Document
                        </button>
                      </div>
                    </form>
                  )}

                  {caseDocs.length === 0 ? (
                    <div className="text-center py-8 text-sm text-[#556B82] dark:text-[#8A9DB2]">
                      No documents indexed for this case yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200/80 dark:border-slate-800 rounded-2xl overflow-hidden">
                      {caseDocs.map((d) => (
                        <div key={d.id} className="p-3.5 bg-white dark:bg-slate-900 flex items-center justify-between hover:bg-slate-50/70 dark:hover:bg-slate-800/50 transition-colors">
                          <div className="space-y-0.5">
                            <div className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">{d.title}</div>
                            <div className="text-sm text-[#556B82] dark:text-[#8A9DB2] tabular-nums leading-snug">
                              {d.documentType} · Filed {d.filingDate} by {d.filedBy}
                            </div>
                          </div>
                          <span className="font-mono tabular-nums text-sm text-[#556B82] dark:text-[#8A9DB2]">{d.fileSize}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Branch Transfer Tab */}
              {activeTab === 'transfer' && (
                <div className="space-y-4">
                  <div className="bg-amber-50 dark:bg-amber-950/30 p-4 rounded-xl border border-amber-200 dark:border-amber-800/60 space-y-2">
                    <div className="font-bold text-amber-900 dark:text-amber-200">Inter-Branch Case Reallocation</div>
                    <p className="text-amber-800 dark:text-amber-300 text-xs">
                      Reallocate this matter between Kampala Head Office and regional branch offices (Fort Portal, Mbarara, Gulu, Masindi, Masaka, Jinja).
                    </p>
                  </div>

                  <form onSubmit={handleTransferSubmit} className="space-y-3 bg-white dark:bg-slate-900 p-4 border border-slate-200/80 dark:border-slate-800 rounded-xl">
                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Select Destination Branch Office *
                      </label>
                      <select
                        value={targetBranchId}
                        onChange={(e) => setTargetBranchId(e.target.value)}
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-2.5 py-1.5"
                      >
                        {branches
                          .filter((b) => b.id !== selectedCase.branchId)
                          .map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name} ({b.city}) — Lead: {b.teamLead}
                            </option>
                          ))}
                      </select>
                    </div>

                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Reason for Transfer / Registry Directive *
                      </label>
                      <textarea
                        required
                        rows={3}
                        value={transferReason}
                        onChange={(e) => setTransferReason(e.target.value)}
                        placeholder="e.g. Venue of trial moved to Fort Portal High Court Circuit for on-site locus visit..."
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-2.5 py-1.5"
                      />
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        className="px-4 py-2 bg-[#0070F2] hover:bg-[#0057D2] text-white rounded-md font-semibold flex items-center gap-1.5 transition-colors"
                      >
                        <ArrowRightLeft className="w-3.5 h-3.5" />
                        <span>Transfer Matter</span>
                      </button>
                    </div>
                  </form>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
