import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import {
  FileSpreadsheet,
  Upload,
  X,
  AlertCircle,
  CheckCircle2,
  Building2,
  Calendar,
  Loader2,
  Lock,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  MortgageService,
  DEFAULT_BANKS,
  MONTHS,
  validateMortgageRequiredFields,
  normalizeMortgageStatus,
} from '../../services/mortgageService';
import {
  FtbMortgageService,
  FTB_MORTGAGES_COLLECTION,
  invalidateFtbMortgageCache,
  validateFtbRequiredFields,
  normalizeFtbStatus,
  normalizeFtbPrnString,
  splitFtbPrns,
} from '../../services/ftbMortgageService';
import {
  OpbMortgageService,
  OPB_MORTGAGES_COLLECTION,
  invalidateOpbMortgageCache,
  validateOpbRequiredFields,
  normalizeOpbPaymentStatus,
  normalizeOpbPrnString,
  splitOpbPrns,
} from '../../services/opbMortgageService';
import { extractExplicitRecordPrnStatus } from '../../utils/mortgagePeriod';
import {
  createMortgageDuplicateIndex,
  mergeMissingMortgageFields,
  MortgageDuplicateMatch,
  resolveEffectivePrnStatus,
} from '../../utils/mortgageDuplicate';
import {
  IDLE_IMPORT_SCAN_PROGRESS,
  ImportPreviewTab,
  ImportScanProgress,
  yieldToMain,
} from '../../utils/importPreviewHelpers';
import {
  getEffectiveUser,
  isUserAdmin,
  canUserImportMortgages,
  canModifyFtbOrOpbMortgages,
  resolveBranchMeta,
} from '../../lib/supabase';
import {
  canUserAccessMortgageBank,
  getDefaultMortgageBankForUser,
  isFinanceTrustBank,
  isOpportunityBank,
} from './banks/bankConfigs';

const DEFAULT_FIRM_BRANCHES = [
  { id: 'kla-hq', name: 'Kampala Central (Head Office)' },
  { id: 'ftp-reg', name: 'Fort Portal Regional Office' },
  { id: 'mbr-reg', name: 'Mbarara Regional Office' },
  { id: 'msk-reg', name: 'Masaka Regional Office' },
  { id: 'jnj-reg', name: 'Jinja Regional Office' },
  { id: 'glu-reg', name: 'Gulu Regional Office' },
  { id: 'msn-reg', name: 'Masindi Regional Office' },
];

export interface ImportMortgagesModalProps {
  defaultBank?: string;
  defaultMonth?: string;
  defaultYear?: number;
  initialFile?: File | null;
  currentUser?: any;
  userPermissions?: any;
  onClose: () => void;
  onSuccess: (meta?: {
    count?: number;
    cloudSaved?: boolean;
    cloudSavedCount?: number;
    failedCount?: number;
    cloudError?: string;
  }) => void;
}

export const ImportMortgagesModal: React.FC<ImportMortgagesModalProps> = ({
  defaultBank = 'Centenary Bank',
  defaultMonth,
  defaultYear,
  initialFile = null,
  currentUser,
  userPermissions,
  onClose,
  onSuccess,
}) => {
  const initialMonth =
    defaultMonth && MONTHS.includes(defaultMonth)
      ? defaultMonth
      : MONTHS[new Date().getMonth()];

  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const isGlobalAdmin = isUserAdmin(effectiveUser);
  const canImportMortgages = useMemo(
    () => canUserImportMortgages(effectiveUser, userPermissions),
    [effectiveUser, userPermissions]
  );
  const assignedBranchMeta = useMemo(
    () =>
      resolveBranchMeta(
        effectiveUser?.branchId || currentUser?.branchId,
        effectiveUser?.branchName || currentUser?.branchName
      ),
    [effectiveUser?.branchId, effectiveUser?.branchName, currentUser?.branchId, currentUser?.branchName]
  );
  const firmBranchOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    DEFAULT_FIRM_BRANCHES.forEach((b) => map.set(b.name.toLowerCase(), b));
    if (assignedBranchMeta.name && !map.has(assignedBranchMeta.name.toLowerCase())) {
      map.set(assignedBranchMeta.name.toLowerCase(), assignedBranchMeta);
    }
    return Array.from(map.values());
  }, [assignedBranchMeta]);

  const defaultAllowedBank = useMemo(
    () => getDefaultMortgageBankForUser(effectiveUser),
    [effectiveUser]
  );
  const [selectedBank, setSelectedBank] = useState<string>(() =>
    canUserAccessMortgageBank(effectiveUser, defaultBank) ? defaultBank : defaultAllowedBank
  );
  const [selectedMonth, setSelectedMonth] = useState<string>(initialMonth);
  const [recordYear, setRecordYear] = useState<number>(
    defaultYear || new Date().getFullYear()
  );
  const [firmBranchStation, setFirmBranchStation] = useState<string>(() => assignedBranchMeta.name);

  const [fileName, setFileName] = useState<string>('');
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [sheetSelection, setSheetSelection] = useState<string>('ALL');
  const [workbookExtractor, setWorkbookExtractor] = useState<
    ((options: {
      bankName: string;
      monthSheet: string;
      recordYear: number;
      sheetSelection?: string;
      firmBranchStation?: string;
      branchId?: string;
    }) => any[]) | null
  >(null);

  const [importing, setImporting] = useState<boolean>(false);
  const [progressMsg, setProgressMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const [existingRecords, setExistingRecords] = useState<any[]>([]);
  const [loadingExistingRecords, setLoadingExistingRecords] = useState<boolean>(false);
  const [liveRecordsReady, setLiveRecordsReady] = useState<boolean>(true);
  const [parseVersion, setParseVersion] = useState<number>(0);
  const [scanProgress, setScanProgress] = useState<ImportScanProgress>(IDLE_IMPORT_SCAN_PROGRESS);
  const [diffReady, setDiffReady] = useState<boolean>(false);
  const [previewTab, setPreviewTab] = useState<ImportPreviewTab>('all');
  const [previewPage, setPreviewPage] = useState<number>(1);
  const [previewPageSize, setPreviewPageSize] = useState<number>(25);

  type GenericClassifiedRow = {
    rec: any;
    rowNum: number;
    category: 'new' | 'update' | 'duplicate' | 'invalid';
    missing: string[];
    updateFilledLabels: string[] | null;
    duplicateInfo: { shortLabel: string; reason: string } | null;
    isBlankPrnUnverified: boolean;
    effectivePrnStatus: 'Verified' | 'Unverified';
  };

  const [diffResult, setDiffResult] = useState<{
    parsedRecords: any[];
    newRecords: any[];
    updateRecords: Array<{
      record: any;
      rowNum: number;
      existingId: string;
      filledFieldLabels: string[];
      match: MortgageDuplicateMatch;
    }>;
    invalidRecords: Array<{ record: any; rowNum: number; missing: string[] }>;
    duplicateRecords: Array<{
      record: any;
      rowNum: number;
      match: MortgageDuplicateMatch;
      shortLabel: string;
      reason: string;
    }>;
    actionableRecords: any[];
    classifiedRows: GenericClassifiedRow[];
    blankPrnCount: number;
  }>({
    parsedRecords: [],
    newRecords: [],
    updateRecords: [],
    invalidRecords: [],
    duplicateRecords: [],
    actionableRecords: [],
    classifiedRows: [],
    blankPrnCount: 0,
  });

  const isMountedRef = useRef<boolean>(true);
  const liveFetchSeqRef = useRef<number>(0);
  const fileLoadSeqRef = useRef<number>(0);
  const diffSeqRef = useRef<number>(0);
  const loadedInitialFileRef = useRef<File | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const bankOptions = useMemo(() => {
    const list = [...DEFAULT_BANKS];
    if (defaultBank && !list.includes(defaultBank)) {
      list.unshift(defaultBank);
    }
    return list.filter((b) => canUserAccessMortgageBank(effectiveUser, b));
  }, [defaultBank, effectiveUser]);

  const isFtbBank = isFinanceTrustBank(selectedBank);
  const isOpbBank = isOpportunityBank(selectedBank);
  const isEstherOnlyTargetBank = isFtbBank || isOpbBank;
  const canImportCurrentBank = isEstherOnlyTargetBank
    ? canModifyFtbOrOpbMortgages(effectiveUser)
    : canImportMortgages;

  const targetCollectionName = isFtbBank
    ? FTB_MORTGAGES_COLLECTION
    : isOpbBank
      ? OPB_MORTGAGES_COLLECTION
      : 'mortgages';

  const loadLiveRegisterLookup = useCallback(
    async (bankName: string): Promise<any[]> => {
      const targetIsFtb = isFinanceTrustBank(bankName);
      const targetIsOpb = isOpportunityBank(bankName);
      if (!targetIsFtb && !targetIsOpb) {
        if (isMountedRef.current) {
          setExistingRecords([]);
          setLoadingExistingRecords(false);
          setLiveRecordsReady(true);
        }
        return [];
      }
      if (!canModifyFtbOrOpbMortgages(effectiveUser)) {
        if (isMountedRef.current) {
          setExistingRecords([]);
          setLoadingExistingRecords(false);
          setLiveRecordsReady(true);
        }
        return [];
      }
      const seq = ++liveFetchSeqRef.current;
      if (isMountedRef.current) {
        setLoadingExistingRecords(true);
        setLiveRecordsReady(false);
        setExistingRecords([]);
      }
      try {
        if (targetIsFtb) {
          invalidateFtbMortgageCache();
          const rows = await FtbMortgageService.fetchFtbPreviewLookup(effectiveUser);
          const safeRows = Array.isArray(rows) ? rows : [];
          if (isMountedRef.current && seq === liveFetchSeqRef.current) {
            setExistingRecords(safeRows);
            setLiveRecordsReady(true);
            setLoadingExistingRecords(false);
          }
          return safeRows;
        }
        invalidateOpbMortgageCache();
        const rows = await OpbMortgageService.fetchOpbPreviewLookup(effectiveUser);
        const safeRows = Array.isArray(rows) ? rows : [];
        if (isMountedRef.current && seq === liveFetchSeqRef.current) {
          setExistingRecords(safeRows);
          setLiveRecordsReady(true);
          setLoadingExistingRecords(false);
        }
        return safeRows;
      } catch (err) {
        console.warn('[ImportMortgagesModal] Live PocketBase lookup warning:', err);
        if (isMountedRef.current && seq === liveFetchSeqRef.current) {
          setExistingRecords([]);
          setLiveRecordsReady(true);
          setLoadingExistingRecords(false);
        }
        return [];
      }
    },
    [effectiveUser]
  );

  useEffect(() => {
    void loadLiveRegisterLookup(selectedBank);
  }, [selectedBank, loadLiveRegisterLookup]);

  const existingRegisterIndex = useMemo(
    () => createMortgageDuplicateIndex(existingRecords),
    [existingRecords]
  );

  // Non-blocking chunked parsing & PocketBase diffing
  useEffect(() => {
    if (!workbookExtractor) {
      setDiffResult({
        parsedRecords: [],
        newRecords: [],
        updateRecords: [],
        invalidRecords: [],
        duplicateRecords: [],
        actionableRecords: [],
        classifiedRows: [],
        blankPrnCount: 0,
      });
      setDiffReady(false);
      return;
    }

    if (isEstherOnlyTargetBank && (loadingExistingRecords || !liveRecordsReady)) {
      setDiffReady(false);
      setScanProgress({
        active: true,
        percent: 45,
        stage: 'Scanning & comparing against PocketBase...',
        detail: `Fetching live ${targetCollectionName} register keys...`,
      });
      return;
    }

    const seq = ++diffSeqRef.current;
    let cancelled = false;

    const runChunkedPreviewDiff = async () => {
      setDiffReady(false);
      setScanProgress({
        active: true,
        percent: 52,
        stage: isEstherOnlyTargetBank
          ? 'Scanning & comparing against PocketBase...'
          : 'Scanning spreadsheet rows...',
        detail: 'Extracting rows from selected sheet(s)...',
      });
      await yieldToMain();
      if (cancelled || !isMountedRef.current || seq !== diffSeqRef.current) return;

      const targetFirmMeta = resolveBranchMeta(
        undefined,
        firmBranchStation || assignedBranchMeta.name
      );
      const rawRows = workbookExtractor({
        bankName: selectedBank,
        monthSheet: selectedMonth,
        recordYear: recordYear || new Date().getFullYear(),
        sheetSelection,
        firmBranchStation: isGlobalAdmin ? firmBranchStation : assignedBranchMeta.name,
        branchId: isGlobalAdmin ? targetFirmMeta.id : assignedBranchMeta.id,
      });

      if (!Array.isArray(rawRows) || rawRows.length === 0) {
        if (cancelled || !isMountedRef.current || seq !== diffSeqRef.current) return;
        setDiffResult({
          parsedRecords: [],
          newRecords: [],
          updateRecords: [],
          invalidRecords: [],
          duplicateRecords: [],
          actionableRecords: [],
          classifiedRows: [],
          blankPrnCount: 0,
        });
        setDiffReady(true);
        setScanProgress(IDLE_IMPORT_SCAN_PROGRESS);
        setPreviewPage(1);
        return;
      }

      const CHUNK_SIZE = 250;
      const normalizedRows: any[] = new Array(rawRows.length);
      for (let i = 0; i < rawRows.length; i += CHUNK_SIZE) {
        const end = Math.min(rawRows.length, i + CHUNK_SIZE);
        for (let idx = i; idx < end; idx += 1) {
          const rec = rawRows[idx];
          if (isFtbBank) {
            const normalizedFtbPrn = normalizeFtbPrnString(
              rec.prn ?? rec.PRN ?? rec.mortgage_no ?? rec.rim_no ?? ''
            );
            normalizedRows[idx] = {
              ...rec,
              prn: normalizedFtbPrn,
              prn_status: resolveEffectivePrnStatus(
                normalizedFtbPrn,
                extractExplicitRecordPrnStatus(rec)
              ),
              borrower_name: String(rec.borrower_name ?? rec.client_name ?? '').trim(),
              date_of_instruction: rec.date_of_instruction || rec.date_of_receipt || '',
              status: normalizeFtbStatus(rec.status, Boolean(rec.date_of_return)),
            };
          } else if (isOpbBank) {
            const borrower = String(rec.borrower_name ?? rec.client_name ?? '').trim();
            const normalizedOpbPrn = normalizeOpbPrnString(
              rec.prn ?? rec.PRN ?? rec.mortgage_no ?? rec.rim_no ?? ''
            );
            normalizedRows[idx] = {
              ...rec,
              prn: normalizedOpbPrn,
              prn_status: resolveEffectivePrnStatus(
                normalizedOpbPrn,
                extractExplicitRecordPrnStatus(rec)
              ),
              borrower_name: borrower,
              client_name: borrower,
              status_of_payment: normalizeOpbPaymentStatus(
                rec.status_of_payment ?? rec.status,
                Number(rec.amount_paid || 0),
                Number(rec.grand_total || 0),
                rec.date_of_payment || ''
              ),
            };
          } else {
            normalizedRows[idx] = rec;
          }
        }
        const pct = 56 + Math.round((end / rawRows.length) * 14);
        setScanProgress({
          active: true,
          percent: pct,
          stage: isEstherOnlyTargetBank
            ? 'Scanning & comparing against PocketBase...'
            : 'Scanning spreadsheet rows...',
          detail: `Normalized ${end.toLocaleString()} of ${rawRows.length.toLocaleString()} rows...`,
        });
        await yieldToMain();
        if (cancelled || !isMountedRef.current || seq !== diffSeqRef.current) return;
      }

      // Stage 1 & 2 for FTB/OPB: O(1) probe + targeted ID hydration for exact missing-field diffs
      let hydratedMatchedById = new Map<string, any>();
      if (isEstherOnlyTargetBank) {
        const matchedRegisterIds = new Set<string>();
        for (let i = 0; i < normalizedRows.length; i += CHUNK_SIZE) {
          const end = Math.min(normalizedRows.length, i + CHUNK_SIZE);
          for (let j = i; j < end; j += 1) {
            const row = normalizedRows[j];
            const check = isFtbBank
              ? validateFtbRequiredFields(row)
              : validateOpbRequiredFields(row);
            if (check.errors.length > 0) continue;
            const regMatch = existingRegisterIndex.findDuplicate(row);
            const id = String(regMatch?.matchedRecord?.id || '').trim();
            if (id) matchedRegisterIds.add(id);
          }
          const pct = 70 + Math.round((end / normalizedRows.length) * 10);
          setScanProgress({
            active: true,
            percent: pct,
            stage: 'Scanning & comparing against PocketBase...',
            detail: `Comparing row ${end.toLocaleString()} of ${normalizedRows.length.toLocaleString()} against ${existingRecords.length.toLocaleString()} live register records...`,
          });
          await yieldToMain();
          if (cancelled || !isMountedRef.current || seq !== diffSeqRef.current) return;
        }

        if (matchedRegisterIds.size > 0) {
          setScanProgress({
            active: true,
            percent: 82,
            stage: 'Scanning & comparing against PocketBase...',
            detail: `Checking missing fields on ${matchedRegisterIds.size.toLocaleString()} matching PocketBase record(s)...`,
          });
          await yieldToMain();
          if (cancelled || !isMountedRef.current || seq !== diffSeqRef.current) return;

          hydratedMatchedById = isFtbBank
            ? await FtbMortgageService.fetchFtbRecordsByIds(
                Array.from(matchedRegisterIds),
                effectiveUser
              )
            : await OpbMortgageService.fetchOpbRecordsByIds(
                Array.from(matchedRegisterIds),
                effectiveUser
              );
          if (cancelled || !isMountedRef.current || seq !== diffSeqRef.current) return;
        }
      }

      // Stage 3: Chunked classification
      const fresh: any[] = [];
      const updates: Array<{
        record: any;
        rowNum: number;
        existingId: string;
        filledFieldLabels: string[];
        match: MortgageDuplicateMatch;
      }> = [];
      const invalid: Array<{ record: any; rowNum: number; missing: string[] }> = [];
      const duplicates: Array<{
        record: any;
        rowNum: number;
        match: MortgageDuplicateMatch;
        shortLabel: string;
        reason: string;
      }> = [];
      const actionable: any[] = [];
      const classifiedRows: GenericClassifiedRow[] = [];
      let blankPrnCount = 0;

      const uploadIndex = createMortgageDuplicateIndex([]);
      const handledRegisterIds = new Set<string>();
      const isMultiSheetSelection = sheetSelection === 'ALL' && sheetNames.length > 1;

      for (let i = 0; i < normalizedRows.length; i += CHUNK_SIZE) {
        const end = Math.min(normalizedRows.length, i + CHUNK_SIZE);
        for (let idx = i; idx < end; idx += 1) {
          const rec = normalizedRows[idx];
          const rowNum = Number(rec?._sourceRowNumber || idx + 1);
          const sheetTag = isMultiSheetSelection
            ? String(rec?.source_sheet || '').trim() || undefined
            : undefined;

          if (isEstherOnlyTargetBank) {
            const prnParts = isFtbBank ? splitFtbPrns(rec.prn) : splitOpbPrns(rec.prn);
            const isBlankPrnUnverified = prnParts.length === 0;
            const effectivePrnStatus = resolveEffectivePrnStatus(
              rec.prn,
              rec.prn_status || rec.payment_status_prn
            );

            const check = isFtbBank
              ? validateFtbRequiredFields(rec)
              : validateOpbRequiredFields(rec);
            if (check.errors.length > 0) {
              const missing: string[] = [];
              if (check.fieldErrors.borrower_name) missing.push('Borrower Name');
              invalid.push({ record: rec, rowNum, missing });
              if (isBlankPrnUnverified) blankPrnCount += 1;
              classifiedRows.push({
                rec,
                rowNum,
                category: 'invalid',
                missing,
                updateFilledLabels: null,
                duplicateInfo: null,
                isBlankPrnUnverified,
                effectivePrnStatus,
              });
              continue;
            }

            const duplicateMatch =
              existingRegisterIndex.findDuplicate(rec) || uploadIndex.findDuplicate(rec);
            if (duplicateMatch) {
              if (duplicateMatch.source === 'upload') {
                duplicates.push({
                  record: rec,
                  rowNum,
                  match: duplicateMatch,
                  shortLabel: duplicateMatch.shortLabel,
                  reason: duplicateMatch.reason,
                });
                if (isBlankPrnUnverified) blankPrnCount += 1;
                classifiedRows.push({
                  rec,
                  rowNum,
                  category: 'duplicate',
                  missing: [],
                  updateFilledLabels: null,
                  duplicateInfo: {
                    shortLabel: duplicateMatch.shortLabel,
                    reason: duplicateMatch.reason,
                  },
                  isBlankPrnUnverified,
                  effectivePrnStatus,
                });
                continue;
              }

              const minimalExisting = duplicateMatch.matchedRecord;
              const existingId = String(minimalExisting?.id || '').trim();
              const existingRec =
                (existingId && hydratedMatchedById.get(existingId)) || minimalExisting;

              if (existingId && handledRegisterIds.has(existingId)) {
                const dupShort = 'Duplicate in file (already matched)';
                const dupReason = `Another row in this spreadsheet already matched ${existingRec?.borrower_name || rec.borrower_name}.`;
                duplicates.push({
                  record: rec,
                  rowNum,
                  match: duplicateMatch,
                  shortLabel: dupShort,
                  reason: dupReason,
                });
                if (isBlankPrnUnverified) blankPrnCount += 1;
                classifiedRows.push({
                  rec,
                  rowNum,
                  category: 'duplicate',
                  missing: [],
                  updateFilledLabels: null,
                  duplicateInfo: { shortLabel: dupShort, reason: dupReason },
                  isBlankPrnUnverified,
                  effectivePrnStatus,
                });
                continue;
              }

              const mergeRes = mergeMissingMortgageFields(existingRec, rec, {
                bank: isFtbBank ? 'ftb' : 'opb',
              });
              if (mergeRes.hasUpdates) {
                if (existingId) handledRegisterIds.add(existingId);
                updates.push({
                  record: rec,
                  rowNum,
                  existingId,
                  filledFieldLabels: mergeRes.filledFieldLabels,
                  match: duplicateMatch,
                });
                actionable.push(rec);
                uploadIndex.add(mergeRes.mergedRecord, {
                  source: 'upload',
                  rowNumber: rowNum,
                  sheetName: sheetTag,
                });
                if (isBlankPrnUnverified) blankPrnCount += 1;
                classifiedRows.push({
                  rec,
                  rowNum,
                  category: 'update',
                  missing: [],
                  updateFilledLabels: mergeRes.filledFieldLabels,
                  duplicateInfo: null,
                  isBlankPrnUnverified,
                  effectivePrnStatus,
                });
                continue;
              }

              if (existingId) handledRegisterIds.add(existingId);
              const skipShort = 'Already up to date (skipped)';
              const skipReason = `${duplicateMatch.reason} No missing fields to fill.`;
              duplicates.push({
                record: rec,
                rowNum,
                match: duplicateMatch,
                shortLabel: skipShort,
                reason: skipReason,
              });
              if (isBlankPrnUnverified) blankPrnCount += 1;
              classifiedRows.push({
                rec,
                rowNum,
                category: 'duplicate',
                missing: [],
                updateFilledLabels: null,
                duplicateInfo: { shortLabel: skipShort, reason: skipReason },
                isBlankPrnUnverified,
                effectivePrnStatus,
              });
              continue;
            }

            fresh.push(rec);
            actionable.push(rec);
            uploadIndex.add(rec, { source: 'upload', rowNumber: rowNum, sheetName: sheetTag });
            if (isBlankPrnUnverified) blankPrnCount += 1;
            classifiedRows.push({
              rec,
              rowNum,
              category: 'new',
              missing: [],
              updateFilledLabels: null,
              duplicateInfo: null,
              isBlankPrnUnverified,
              effectivePrnStatus,
            });
            continue;
          }

          // General non-FTB/OPB banks
          const check = validateMortgageRequiredFields(rec);
          const refVal = String(rec.mortgage_no || rec.rim_no || rec.prn || '').trim();
          const isBlankPrnUnverified = !refVal;
          const effectivePrnStatus: 'Verified' | 'Unverified' = isBlankPrnUnverified
            ? 'Unverified'
            : 'Verified';
          if (check.errors.length > 0) {
            const missing: string[] = [];
            if (check.fieldErrors.borrower_name) missing.push('Borrower Name');
            if (check.fieldErrors.mortgage_no) missing.push('Mortgage / RIM No.');
            invalid.push({ record: rec, rowNum, missing });
            if (isBlankPrnUnverified) blankPrnCount += 1;
            classifiedRows.push({
              rec,
              rowNum,
              category: 'invalid',
              missing,
              updateFilledLabels: null,
              duplicateInfo: null,
              isBlankPrnUnverified,
              effectivePrnStatus,
            });
          } else {
            fresh.push(rec);
            actionable.push(rec);
            if (isBlankPrnUnverified) blankPrnCount += 1;
            classifiedRows.push({
              rec,
              rowNum,
              category: 'new',
              missing: [],
              updateFilledLabels: null,
              duplicateInfo: null,
              isBlankPrnUnverified,
              effectivePrnStatus,
            });
          }
        }

        const pct = 85 + Math.round((end / normalizedRows.length) * 14);
        setScanProgress({
          active: true,
          percent: pct,
          stage: isEstherOnlyTargetBank
            ? 'Scanning & comparing against PocketBase...'
            : 'Scanning spreadsheet rows...',
          detail: `Classified ${end.toLocaleString()} of ${normalizedRows.length.toLocaleString()} rows...`,
        });
        await yieldToMain();
        if (cancelled || !isMountedRef.current || seq !== diffSeqRef.current) return;
      }

      if (cancelled || !isMountedRef.current || seq !== diffSeqRef.current) return;
      setDiffResult({
        parsedRecords: normalizedRows,
        newRecords: fresh,
        updateRecords: updates,
        invalidRecords: invalid,
        duplicateRecords: duplicates,
        actionableRecords: actionable,
        classifiedRows,
        blankPrnCount,
      });
      setDiffReady(true);
      setScanProgress(IDLE_IMPORT_SCAN_PROGRESS);
      setPreviewPage(1);
    };

    void runChunkedPreviewDiff();

    return () => {
      cancelled = true;
    };
  }, [
    workbookExtractor,
    parseVersion,
    selectedBank,
    selectedMonth,
    recordYear,
    sheetSelection,
    sheetNames.length,
    firmBranchStation,
    assignedBranchMeta.name,
    assignedBranchMeta.id,
    isGlobalAdmin,
    isFtbBank,
    isOpbBank,
    isEstherOnlyTargetBank,
    targetCollectionName,
    existingRegisterIndex,
    existingRecords.length,
    liveRecordsReady,
    loadingExistingRecords,
    effectiveUser,
  ]);

  const {
    parsedRecords,
    newRecords,
    updateRecords,
    invalidRecords,
    duplicateRecords,
    actionableRecords,
    classifiedRows,
    blankPrnCount,
  } = diffResult;

  const filteredPreviewRows = useMemo(() => {
    switch (previewTab) {
      case 'new':
        return classifiedRows.filter((row) => row.category === 'new');
      case 'updates':
        return classifiedRows.filter((row) => row.category === 'update');
      case 'skipped':
        return classifiedRows.filter(
          (row) => row.category === 'duplicate' || row.category === 'invalid'
        );
      case 'blank_prn':
        return classifiedRows.filter((row) => row.isBlankPrnUnverified);
      case 'all':
      default:
        return classifiedRows;
    }
  }, [classifiedRows, previewTab]);

  const totalPreviewPages = Math.max(1, Math.ceil(filteredPreviewRows.length / previewPageSize));
  const safePreviewPage = Math.min(previewPage, totalPreviewPages);

  const paginatedPreviewRows = useMemo(() => {
    const start = (safePreviewPage - 1) * previewPageSize;
    return filteredPreviewRows.slice(start, start + previewPageSize);
  }, [filteredPreviewRows, safePreviewPage, previewPageSize]);

  const handleSelectPreviewTab = (tab: ImportPreviewTab) => {
    setPreviewTab(tab);
    setPreviewPage(1);
  };

  const handleFileLoad = useCallback(
    async (file: File) => {
      const loadSeq = ++fileLoadSeqRef.current;
      setErrorMsg(null);
      setSuccessMsg(null);
      setProgressMsg(null);
      setFileName(file.name);
      setWorkbookExtractor(null);
      setSheetNames([]);
      setPreviewTab('all');
      setPreviewPage(1);
      setDiffReady(false);
      setScanProgress({
        active: true,
        percent: 10,
        stage: isEstherOnlyTargetBank
          ? 'Scanning & comparing against PocketBase...'
          : 'Scanning spreadsheet...',
        detail: `Reading ${file.name}${isEstherOnlyTargetBank ? ` & fetching live ${targetCollectionName} keys` : ''}...`,
      });

      await yieldToMain();
      if (!isMountedRef.current || loadSeq !== fileLoadSeqRef.current) return;

      try {
        const [wb] = await Promise.all([
          MortgageService.readExcelWorkbook(file),
          isEstherOnlyTargetBank ? loadLiveRegisterLookup(selectedBank) : Promise.resolve([]),
        ]);
        if (!isMountedRef.current || loadSeq !== fileLoadSeqRef.current) return;

        setSheetNames(wb.sheetNames);
        setWorkbookExtractor(() => wb.extractRecords);
        setParseVersion((v) => v + 1);

        // Auto-select sheet if one matches the currently selected month
        const shortMonth = selectedMonth.slice(0, 3).toLowerCase();
        const fullMonth = selectedMonth.toLowerCase();
        const matchingSheet = wb.sheetNames.find((s) => {
          const clean = s.trim().toLowerCase();
          return clean === fullMonth || clean === shortMonth || clean.includes(fullMonth);
        });

        if (wb.sheetNames.length === 1) {
          setSheetSelection(wb.sheetNames[0]);
        } else if (matchingSheet) {
          setSheetSelection(matchingSheet);
        } else {
          setSheetSelection('ALL');
        }
      } catch (err: any) {
        if (!isMountedRef.current || loadSeq !== fileLoadSeqRef.current) return;
        setWorkbookExtractor(null);
        setSheetNames([]);
        setDiffReady(false);
        setScanProgress(IDLE_IMPORT_SCAN_PROGRESS);
        setErrorMsg(
          err?.message ||
            'Could not read Excel file. Please ensure it is a valid .xlsx, .xls, or .csv workbook.'
        );
      }
    },
    [selectedMonth, selectedBank, isEstherOnlyTargetBank, targetCollectionName, loadLiveRegisterLookup]
  );

  useEffect(() => {
    if (initialFile && loadedInitialFileRef.current !== initialFile) {
      loadedInitialFileRef.current = initialFile;
      handleFileLoad(initialFile);
    }
  }, [initialFile, handleFileLoad]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      handleFileLoad(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleFileLoad(file);
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!canImportCurrentBank) {
      setErrorMsg(
        isEstherOnlyTargetBank
          ? `Access Denied: Only Super Admin or Esther Jean is authorized to import ${selectedBank} records.`
          : 'Access Denied: Bulk mortgage import requires a Super Admin role or explicit can_import_mortgages permission.'
      );
      return;
    }

    if (!workbookExtractor) {
      setErrorMsg('Please select an Excel file (.xlsx, .xls, or .csv) first.');
      return;
    }

    if (
      scanProgress.active ||
      !diffReady ||
      (isEstherOnlyTargetBank && (loadingExistingRecords || !liveRecordsReady))
    ) {
      setErrorMsg(
        'Still scanning spreadsheet & comparing against live PocketBase records. Please wait a moment and try again.'
      );
      return;
    }

    if (parsedRecords.length === 0) {
      setErrorMsg('No mortgage rows were detected in the selected sheet.');
      return;
    }

    if (actionableRecords.length === 0) {
      if (duplicateRecords.length > 0 && invalidRecords.length === 0) {
        setErrorMsg(
          `No changes needed: all ${duplicateRecords.length} detected row(s) already exist in ${selectedBank} with no missing fields to fill (or are duplicates within the file).`
        );
      } else {
        const requiredLabel = isEstherOnlyTargetBank
          ? 'Borrower Name'
          : 'Borrower Name or Mortgage / RIM No.';
        setErrorMsg(
          `Cannot import: no actionable rows remain (${invalidRecords.length} missing ${requiredLabel}${duplicateRecords.length > 0 ? `, ${duplicateRecords.length} unchanged/duplicate` : ''}).`
        );
      }
      return;
    }

    setImporting(true);
    setProgressMsg(
      updateRecords.length > 0 && newRecords.length > 0
        ? `Adding ${newRecords.length} new record(s) and filling missing fields on ${updateRecords.length} existing ${selectedBank} record(s)...`
        : updateRecords.length > 0
          ? `Filling missing fields on ${updateRecords.length} existing ${selectedBank} record(s)...`
          : `Importing ${actionableRecords.length} record(s) into ${selectedBank} (${selectedMonth} ${recordYear})...`
    );

    try {
      const result = await MortgageService.importExcelMortgages(
        actionableRecords,
        selectedBank,
        (msg) => setProgressMsg(msg),
        currentUser,
        userPermissions
      );

      if (result.success && result.cloudSaved && !result.failedCount) {
        setSuccessMsg(
          `Successfully saved ${result.count} mortgage records to ${selectedBank} (${selectedMonth} ${recordYear}).`
        );
        setTimeout(() => {
          onSuccess({
            count: result.count,
            cloudSaved: true,
            cloudSavedCount: result.cloudSavedCount ?? result.count,
            failedCount: 0,
          });
          onClose();
        }, 900);
      } else if (result.success && result.count > 0) {
        const failedSample = (result.failedRows || [])
          .slice(0, 3)
          .map((f) => `Row ${f.rowIndex} (${f.clientName}): ${f.error}`)
          .join(' • ');
        const warningText =
          result.failedCount && result.failedCount > 0
            ? `Saved ${result.count} of ${result.totalAttempted || actionableRecords.length} records, but ${result.failedCount} row(s) failed to sync.${failedSample ? ` ${failedSample}` : ''}`
            : result.cloudError || 'Some rows could not be synced to the central database.';
        setSuccessMsg(`Saved ${result.count} records to ${selectedBank}.`);
        setErrorMsg(warningText);
        onSuccess({
          count: result.count,
          cloudSaved: false,
          cloudSavedCount: result.cloudSavedCount ?? result.count,
          failedCount: result.failedCount,
          cloudError: warningText,
        });
      } else {
        const failedSample = (result.failedRows || [])
          .slice(0, 3)
          .map((f) => `Row ${f.rowIndex} (${f.clientName}): ${f.error}`)
          .join(' • ');
        setErrorMsg(
          failedSample
            ? `${result.error || 'Import failed to sync to the central database.'} (${failedSample})`
            : result.error || 'Import failed. Please check the file format and permissions, then try again.'
        );
      }
    } catch (err: any) {
      console.error('Mortgage import error:', err);
      setErrorMsg(err?.message || 'Unexpected error occurred during bulk import.');
    } finally {
      setImporting(false);
      setProgressMsg(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-3xl max-h-[94vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="bg-gradient-to-r from-emerald-900 via-teal-900 to-slate-900 px-6 py-4 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-emerald-300">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white tracking-wide">
                Import Excel Mortgages Data
              </h2>
              <p className="text-[11px] text-emerald-200/90 mt-0.5">
                Upload an Excel register (.xlsx, .xls, .csv) directly into the selected Bank &amp; Month
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={importing}
            className="text-slate-300 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        {!canImportMortgages ? (
          <div className="p-8 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-full bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 flex items-center justify-center text-rose-600 dark:text-rose-400">
              <Lock className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Access Restricted</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Bulk Excel mortgage imports are strictly restricted to Super Admins and staff granted the{' '}
                <code className="font-mono text-[11px]">can_import_mortgages</code> permission.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold transition"
            >
              Close Window
            </button>
          </div>
        ) : (
        <form onSubmit={handleImport} className="p-6 space-y-5 overflow-y-auto flex-1 text-xs">
          {/* Feedback Banners */}
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 flex items-center gap-2.5 text-rose-800 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
          {progressMsg && (
            <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 flex items-center justify-between text-blue-800 dark:text-blue-300">
              <span>{progressMsg}</span>
              <Loader2 className="w-4 h-4 animate-spin shrink-0 text-blue-600 dark:text-blue-400" />
            </div>
          )}
          {isEstherOnlyTargetBank && !canImportCurrentBank && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-center gap-2.5 text-amber-900 dark:text-amber-200 font-medium">
              <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>
                View-Only Restriction: Only Super Admin or Esther Jean is authorized to import records into {selectedBank}.
              </span>
            </div>
          )}
          {successMsg && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-center gap-2.5 text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="font-medium">{successMsg}</span>
            </div>
          )}

          {/* Target Destination: Bank, Month, Year */}
          <div className="bg-slate-50 dark:bg-slate-800/50 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3">
            <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-100 font-bold uppercase tracking-wider text-[11px]">
              <Building2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>1. Target Bank &amp; Reporting Month</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3.5">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Target Bank <span className="text-rose-500">*</span>
                </label>
                <select
                  value={selectedBank}
                  onChange={(e) => setSelectedBank(e.target.value)}
                  disabled={importing}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                >
                  {bankOptions.map((bank) => (
                    <option key={bank} value={bank}>
                      {bank}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  MK Firm Branch (MK Office) <span className="text-rose-500">*</span>
                </label>
                <select
                  value={firmBranchStation}
                  onChange={(e) => setFirmBranchStation(e.target.value)}
                  disabled={importing || !isGlobalAdmin}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-none disabled:opacity-60"
                >
                  {firmBranchOptions.map((b) => (
                    <option key={b.id} value={b.name}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Target Month <span className="text-rose-500">*</span>
                </label>
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  disabled={importing}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                >
                  {MONTHS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Record Year <span className="text-rose-500">*</span>
                </label>
                <input
                  type="number"
                  required
                  value={recordYear}
                  onChange={(e) =>
                    setRecordYear(parseInt(e.target.value, 10) || new Date().getFullYear())
                  }
                  disabled={importing}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-semibold tabular-nums focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Excel File Upload Area */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-100 font-bold uppercase tracking-wider text-[11px]">
              <Calendar className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>2. Select Excel Workbook (.xlsx, .xls, .csv)</span>
            </div>

            <label
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`flex flex-col items-center justify-center border-2 border-dashed rounded-2xl p-6 cursor-pointer transition ${
                isDragging
                  ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                  : 'border-slate-300 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40 hover:border-emerald-400 hover:bg-emerald-50/30 dark:hover:bg-emerald-950/20'
              }`}
            >
              <Upload className="w-7 h-7 text-emerald-600 dark:text-emerald-400 mb-2" />
              <span className="font-semibold text-slate-800 dark:text-slate-100 text-sm">
                {fileName ? fileName : 'Click to browse or drag & drop Excel file'}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 text-center">
                {isFtbBank
                  ? 'Supports Finance Trust sheets with PRN, Date of Instruction, Borrower Name, Branch, Property Description, Loan Amount, Disbursements, Legal Fees, VAT & Grand Total'
                  : isOpbBank
                  ? 'Supports Opportunity Bank (.xlsx, .xls, .csv) spreadsheets imported directly into the independent opb_mortgages register'
                  : 'Supports tracker sheets with Name, Branch, RIM NO., Description, Loan Amount, Disbursements, Legal Fees, VAT & Grand Total'}
              </span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileChange}
                disabled={importing}
                className="hidden"
              />
            </label>
          </div>

          {/* Immediate Non-Blocking Scanning & PocketBase Diff Progress Banner */}
          {scanProgress.active && (
            <div className="bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200 font-semibold">
                  <Loader2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 animate-spin shrink-0" />
                  <span>{scanProgress.stage || 'Scanning & comparing against PocketBase...'}</span>
                </div>
                <span className="font-mono text-xs font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
                  {Math.min(100, Math.max(0, Math.round(scanProgress.percent)))}%
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-emerald-100 dark:bg-emerald-950 overflow-hidden">
                <div
                  className="h-full bg-emerald-600 dark:bg-emerald-400 rounded-full transition-all duration-150"
                  style={{ width: `${Math.min(100, Math.max(4, Math.round(scanProgress.percent)))}%` }}
                />
              </div>
              {scanProgress.detail && (
                <p className="text-[11px] text-emerald-800/90 dark:text-emerald-300/90 tabular-nums">
                  {scanProgress.detail}
                </p>
              )}
            </div>
          )}

          {/* Sheet Selector, Pre-Import Summary & Paginated Live Preview */}
          {sheetNames.length > 0 && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 space-y-3.5 shadow-2xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="font-bold text-slate-800 dark:text-slate-100 block tabular-nums">
                    {scanProgress.active || !diffReady || (isEstherOnlyTargetBank && (loadingExistingRecords || !liveRecordsReady))
                      ? `Workbook Preview — Scanning & comparing against ${targetCollectionName}...`
                      : `Pre-Import Summary (${parsedRecords.length.toLocaleString()} row${parsedRecords.length === 1 ? '' : 's'}${isEstherOnlyTargetBank ? ` vs ${existingRecords.length.toLocaleString()} live register records` : ''})`}
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Destination: <strong className="text-emerald-700 dark:text-emerald-400">{selectedBank}</strong> ·{' '}
                    <strong className="text-blue-700 dark:text-blue-400">{selectedMonth} {recordYear}</strong>
                  </span>
                </div>

                {sheetNames.length > 1 && (
                  <div className="flex items-center gap-2">
                    <label className="font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      Excel Sheet:
                    </label>
                    <select
                      value={sheetSelection}
                      onChange={(e) => setSheetSelection(e.target.value)}
                      disabled={importing || scanProgress.active}
                      className="bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    >
                      <option value="ALL">All Sheets ({sheetNames.length})</option>
                      {sheetNames.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {diffReady && !scanProgress.active && parsedRecords.length > 0 && (
                <>
                  {/* Filterable Pre-Import Summary Tabs */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    <button
                      type="button"
                      onClick={() => handleSelectPreviewTab('all')}
                      className={`text-left px-3 py-2 rounded-xl border transition ${
                        previewTab === 'all'
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100 shadow-xs'
                          : 'bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-wide opacity-80">All Rows</div>
                      <div className="text-sm font-bold font-mono tabular-nums mt-0.5">
                        {classifiedRows.length.toLocaleString()}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleSelectPreviewTab('new')}
                      className={`text-left px-3 py-2 rounded-xl border transition ${
                        previewTab === 'new'
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                          : 'bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/50'
                      }`}
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-wide opacity-85">New Entries</div>
                      <div className="text-sm font-bold font-mono tabular-nums mt-0.5">
                        {newRecords.length.toLocaleString()}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleSelectPreviewTab('updates')}
                      className={`text-left px-3 py-2 rounded-xl border transition ${
                        previewTab === 'updates'
                          ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                          : 'bg-blue-50/70 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800/60 hover:bg-blue-100/70 dark:hover:bg-blue-950/50'
                      }`}
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-wide opacity-85">Updates (Missing)</div>
                      <div className="text-sm font-bold font-mono tabular-nums mt-0.5">
                        {updateRecords.length.toLocaleString()}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleSelectPreviewTab('skipped')}
                      className={`text-left px-3 py-2 rounded-xl border transition ${
                        previewTab === 'skipped'
                          ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                          : 'bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60 hover:bg-amber-100/70 dark:hover:bg-amber-950/50'
                      }`}
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-wide opacity-85">Duplicates / Skipped</div>
                      <div className="text-sm font-bold font-mono tabular-nums mt-0.5">
                        {(duplicateRecords.length + invalidRecords.length).toLocaleString()}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleSelectPreviewTab('blank_prn')}
                      className={`text-left px-3 py-2 rounded-xl border transition col-span-2 sm:col-span-1 ${
                        previewTab === 'blank_prn'
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                          : 'bg-indigo-50/70 dark:bg-indigo-950/30 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60 hover:bg-indigo-100/70 dark:hover:bg-indigo-950/50'
                      }`}
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-wide opacity-85">Blank PRN → Unverified</div>
                      <div className="text-sm font-bold font-mono tabular-nums mt-0.5">
                        {blankPrnCount.toLocaleString()}
                      </div>
                    </button>
                  </div>

                  {updateRecords.length > 0 && (
                    <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-blue-900 dark:text-blue-200 text-xs flex items-start gap-2.5">
                      <CheckCircle2 className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="font-semibold">
                          {updateRecords.length} matching existing record(s) will have missing fields filled only — existing values stay intact.
                        </div>
                        <div className="text-[11px] opacity-90">
                          {updateRecords
                            .slice(0, 3)
                            .map((item) => `Row ${item.rowNum}: fills ${item.filledFieldLabels.slice(0, 3).join(', ')}`)
                            .join('; ')}
                          {updateRecords.length > 3 ? ` + ${updateRecords.length - 3} more` : ''}
                        </div>
                      </div>
                    </div>
                  )}

                  {duplicateRecords.length > 0 && (
                    <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs flex items-start gap-2.5">
                      <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="font-semibold">
                          {duplicateRecords.length} unchanged or duplicate row(s) will be skipped automatically.
                        </div>
                        <div className="text-[11px] opacity-90">
                          {duplicateRecords
                            .slice(0, 3)
                            .map((item) => `Row ${item.rowNum}: ${item.shortLabel}`)
                            .join('; ')}
                          {duplicateRecords.length > 3 ? ` + ${duplicateRecords.length - 3} more` : ''}
                        </div>
                      </div>
                    </div>
                  )}

                  {invalidRecords.length > 0 && (
                    <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-800 dark:text-rose-300 text-xs flex items-start gap-2.5">
                      <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="font-semibold">
                          {invalidRecords.length} row(s) are missing required{' '}
                          {isEstherOnlyTargetBank
                            ? 'Borrower Name'
                            : 'Borrower Name or Mortgage / RIM No.'}
                          .
                        </div>
                        <div className="text-[11px] opacity-90">
                          Incomplete rows (e.g. Row{' '}
                          {invalidRecords
                            .slice(0, 4)
                            .map((item) => `${item.rowNum} [${item.missing.join(', ')}]`)
                            .join('; ')}
                          {invalidRecords.length > 4 ? ` + ${invalidRecords.length - 4} more` : ''}) are highlighted below and will be skipped.
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Paginated Preview Table */}
                  <div className="w-full max-w-full overflow-x-auto overscroll-x-contain border border-slate-200/80 dark:border-slate-800 rounded-2xl">
                    {paginatedPreviewRows.length === 0 ? (
                      <div className="p-6 text-center text-slate-500 dark:text-slate-400 text-xs">
                        No rows match this filter tab.
                      </div>
                    ) : (
                      <table className="w-full min-w-max text-left text-[11px] border-collapse">
                        <thead className="bg-slate-50/90 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-b border-slate-200/80 dark:border-slate-800">
                          <tr className="divide-x divide-slate-200/60 dark:divide-slate-800 whitespace-nowrap">
                            <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Row</th>
                            <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Action</th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">
                              {isFtbBank ? 'Date of Instruction' : 'Date of Receipt'}
                            </th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">Client / Borrower Name *</th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">
                              {isEstherOnlyTargetBank ? 'PRN' : 'Mortgage / RIM No. *'}
                            </th>
                            {isEstherOnlyTargetBank && (
                              <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">PRN Status</th>
                            )}
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">Status</th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">Bank Branch Station</th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">Firm Office (MK)</th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">Property Description</th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap text-right">Loan Amount</th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap text-right">Disbursements</th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap text-right">Legal Fees</th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap text-right">VAT 18%</th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap text-right">Grand Total</th>
                            <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">Comments</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                          {paginatedPreviewRows.map(
                            (
                              {
                                rec,
                                rowNum,
                                category,
                                missing,
                                updateFilledLabels,
                                duplicateInfo,
                                isBlankPrnUnverified,
                                effectivePrnStatus,
                              },
                              i
                            ) => {
                              const isInvalidRow = category === 'invalid' || missing.length > 0;
                              const isUpdateRow = category === 'update';
                              const isDuplicateRow = category === 'duplicate';
                              const missingName = !String(rec.borrower_name || rec.client_name || '').trim();
                              const refValue = isEstherOnlyTargetBank
                                ? String(rec.prn || '').trim()
                                : String(rec.mortgage_no || rec.rim_no || rec.prn || '').trim();
                              const missingRef = !isEstherOnlyTargetBank && !refValue;
                              const displayDate = isFtbBank
                                ? rec.date_of_instruction || rec.date_of_receipt || '-'
                                : rec.date_of_receipt || rec.date_of_instruction || '-';
                              const displayStatus = isFtbBank
                                ? normalizeFtbStatus(rec.status, Boolean(rec.date_of_return))
                                : isOpbBank
                                  ? normalizeOpbPaymentStatus(
                                      rec.status_of_payment ?? rec.status,
                                      Number(rec.amount_paid || 0),
                                      Number(rec.grand_total || 0),
                                      rec.date_of_payment || ''
                                    )
                                  : normalizeMortgageStatus(rec.status, Boolean(rec.date_of_return));
                              return (
                                <tr
                                  key={`${rowNum}-${i}`}
                                  className={`divide-x divide-slate-100/70 dark:divide-slate-800/70 whitespace-nowrap ${
                                    isInvalidRow
                                      ? 'bg-rose-50/70 dark:bg-rose-950/30'
                                      : isUpdateRow
                                        ? 'bg-blue-50/70 dark:bg-blue-950/30'
                                        : isDuplicateRow
                                          ? 'bg-amber-50/70 dark:bg-amber-950/30'
                                          : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/50'
                                  }`}
                                >
                                  <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">{rowNum}</td>
                                  <td className="py-2.5 px-3 whitespace-nowrap">
                                    <span
                                      className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                                        isInvalidRow
                                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300'
                                          : isUpdateRow
                                            ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300'
                                            : isDuplicateRow
                                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300'
                                              : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                                      }`}
                                    >
                                      {isInvalidRow
                                        ? 'Incomplete'
                                        : isUpdateRow
                                          ? 'Update'
                                          : isDuplicateRow
                                            ? 'Skipped'
                                            : 'New'}
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-3.5 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                    {displayDate ? String(displayDate).slice(0, 10) : '-'}
                                  </td>
                                  <td
                                    className={`py-2.5 px-3.5 font-semibold whitespace-nowrap ${
                                      missingName
                                        ? 'text-rose-700 dark:text-rose-300 bg-rose-100/80 dark:bg-rose-900/40'
                                        : isUpdateRow
                                          ? 'text-blue-900 dark:text-blue-200'
                                          : isDuplicateRow
                                            ? 'text-amber-900 dark:text-amber-200'
                                            : 'text-slate-900 dark:text-slate-100'
                                    }`}
                                  >
                                    {missingName ? 'Missing Borrower Name' : rec.borrower_name || rec.client_name || '-'}
                                    {isUpdateRow && updateFilledLabels && (
                                      <span className="block text-[10px] font-medium text-blue-700 dark:text-blue-300">
                                        Fills: {updateFilledLabels.slice(0, 2).join(', ')}
                                        {updateFilledLabels.length > 2 ? ` +${updateFilledLabels.length - 2}` : ''}
                                      </span>
                                    )}
                                    {duplicateInfo && (
                                      <span
                                        title={duplicateInfo.reason}
                                        className="block text-[10px] font-medium text-amber-700 dark:text-amber-300"
                                      >
                                        {duplicateInfo.shortLabel}
                                      </span>
                                    )}
                                  </td>
                                  <td
                                    className={`py-2.5 px-3.5 font-mono tabular-nums whitespace-nowrap ${
                                      missingRef
                                        ? 'text-rose-700 dark:text-rose-300 bg-rose-100/80 dark:bg-rose-900/40 font-semibold'
                                        : ''
                                    }`}
                                  >
                                    {missingRef ? (
                                      'Missing Mortgage / RIM No.'
                                    ) : isEstherOnlyTargetBank && isBlankPrnUnverified ? (
                                      <span className="text-slate-400 italic">Blank</span>
                                    ) : (
                                      refValue || '-'
                                    )}
                                  </td>
                                  {isEstherOnlyTargetBank && (
                                    <td className="py-2.5 px-3.5 whitespace-nowrap font-semibold">
                                      <span
                                        className={
                                          effectivePrnStatus === 'Verified'
                                            ? 'text-emerald-700 dark:text-emerald-400'
                                            : 'text-amber-700 dark:text-amber-400'
                                        }
                                      >
                                        {effectivePrnStatus}
                                      </span>
                                    </td>
                                  )}
                                  <td className="py-2.5 px-3.5 whitespace-nowrap font-medium text-slate-700 dark:text-slate-200">
                                    {displayStatus}
                                  </td>
                                  <td className="py-2.5 px-3.5 whitespace-nowrap">{rec.bank_branch_station || rec.branch || '-'}</td>
                                  <td className="py-2.5 px-3.5 text-slate-500 dark:text-slate-400 whitespace-nowrap">{rec.firm_branch_station || firmBranchStation}</td>
                                  <td className="py-2.5 px-3.5 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                    {rec.property_description || '-'}
                                  </td>
                                  <td className="py-2.5 px-3.5 font-mono tabular-nums text-right whitespace-nowrap">
                                    UGX {Number(rec.loan_amount || 0).toLocaleString()}
                                  </td>
                                  <td className="py-2.5 px-3.5 font-mono tabular-nums text-right whitespace-nowrap">
                                    UGX {Number(rec.total_disbursements || 0).toLocaleString()}
                                  </td>
                                  <td className="py-2.5 px-3.5 font-mono tabular-nums text-right whitespace-nowrap">
                                    UGX {Number(rec.legal_fees || 0).toLocaleString()}
                                  </td>
                                  <td className="py-2.5 px-3.5 font-mono tabular-nums text-right whitespace-nowrap">
                                    UGX {Number(rec.vat_18 || 0).toLocaleString()}
                                  </td>
                                  <td className="py-2.5 px-3.5 font-mono tabular-nums text-right font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                                    UGX {Number(rec.grand_total || 0).toLocaleString()}
                                  </td>
                                  <td className="py-2.5 px-3.5 text-slate-600 dark:text-slate-400 whitespace-nowrap">{rec.comments || '-'}</td>
                                </tr>
                              );
                            }
                          )}
                        </tbody>
                      </table>
                    )}

                    {/* Preview Pagination Bar */}
                    {filteredPreviewRows.length > 0 && (
                      <div className="bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300 border-t border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 tabular-nums">
                        <span>
                          Showing{' '}
                          <strong>
                            {((safePreviewPage - 1) * previewPageSize + 1).toLocaleString()}–
                            {Math.min(
                              safePreviewPage * previewPageSize,
                              filteredPreviewRows.length
                            ).toLocaleString()}
                          </strong>{' '}
                          of <strong>{filteredPreviewRows.length.toLocaleString()}</strong> row
                          {filteredPreviewRows.length === 1 ? '' : 's'}
                        </span>
                        <div className="flex items-center gap-2">
                          <select
                            value={previewPageSize}
                            onChange={(e) => {
                              setPreviewPageSize(Number(e.target.value));
                              setPreviewPage(1);
                            }}
                            className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200"
                          >
                            <option value={25}>25 / page</option>
                            <option value={50}>50 / page</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => setPreviewPage((p) => Math.max(1, p - 1))}
                            disabled={safePreviewPage <= 1}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 transition"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                            Prev
                          </button>
                          <span className="font-mono text-[11px] px-1">
                            {safePreviewPage} / {totalPreviewPages}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewPage((p) => Math.min(totalPreviewPages, p + 1))
                            }
                            disabled={safePreviewPage >= totalPreviewPages}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 transition"
                          >
                            Next
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

              {diffReady && !scanProgress.active && parsedRecords.length === 0 && (
                <div className="p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl text-amber-800 dark:text-amber-300 text-xs">
                  No mortgage rows were found in this sheet selection.
                </div>
              )}
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200/80 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              disabled={importing}
              className="px-4 py-2 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg font-medium transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                importing ||
                scanProgress.active ||
                !diffReady ||
                (isEstherOnlyTargetBank && (loadingExistingRecords || !liveRecordsReady)) ||
                actionableRecords.length === 0 ||
                !canImportCurrentBank
              }
              className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold shadow-xs disabled:opacity-50 transition flex items-center gap-1.5"
            >
              {scanProgress.active || (sheetNames.length > 0 && !diffReady) ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5" />
              )}
              <span>
                {importing
                  ? 'Importing Records...'
                  : scanProgress.active || (sheetNames.length > 0 && !diffReady)
                    ? 'Scanning & Comparing...'
                    : actionableRecords.length > 0
                      ? newRecords.length > 0 && updateRecords.length > 0
                        ? `Import ${newRecords.length} New & Fill ${updateRecords.length} Existing`
                        : updateRecords.length > 0
                          ? `Fill Missing Fields on ${updateRecords.length} Existing`
                          : invalidRecords.length + duplicateRecords.length > 0
                            ? `Import ${newRecords.length} New Records (${invalidRecords.length + duplicateRecords.length} Skipped)`
                            : `Import ${newRecords.length} Records to ${selectedMonth}`
                      : 'Import Excel Data'}
              </span>
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
};

export default ImportMortgagesModal;
