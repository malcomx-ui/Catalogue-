import React, { useState, useMemo, useEffect, useCallback } from 'react';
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
} from 'lucide-react';
import {
  MortgageService,
  DEFAULT_BANKS,
  MONTHS,
  validateMortgageRequiredFields,
  normalizeMortgageStatus,
} from '../../services/mortgageService';
import {
  validateFtbRequiredFields,
  normalizeFtbStatus,
  normalizeFtbPrnString,
} from '../../services/ftbMortgageService';
import {
  normalizeOpbPaymentStatus,
  normalizeOpbPrnString,
} from '../../services/opbMortgageService';
import { extractExplicitRecordPrnStatus } from '../../utils/mortgagePeriod';
import { resolveEffectivePrnStatus } from '../../utils/mortgageDuplicate';
import {
  getEffectiveUser,
  isUserAdmin,
  isStrictSuperAdmin,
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
  const isStrictSuper = isStrictSuperAdmin(effectiveUser);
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

  const bankOptions = useMemo(() => {
    const list = [...DEFAULT_BANKS];
    if (defaultBank && !list.includes(defaultBank)) {
      list.unshift(defaultBank);
    }
    return list.filter((b) => canUserAccessMortgageBank(effectiveUser, b));
  }, [defaultBank, effectiveUser]);

  // Live parsed records whenever bank, month, year, firm branch, or sheet changes
  const parsedRecords = useMemo(() => {
    if (!workbookExtractor) return [];
    const targetFirmMeta = resolveBranchMeta(undefined, firmBranchStation || assignedBranchMeta.name);
    return workbookExtractor({
      bankName: selectedBank,
      monthSheet: selectedMonth,
      recordYear: recordYear || new Date().getFullYear(),
      sheetSelection,
      firmBranchStation: isGlobalAdmin ? firmBranchStation : assignedBranchMeta.name,
      branchId: isGlobalAdmin ? targetFirmMeta.id : assignedBranchMeta.id,
    });
  }, [
    workbookExtractor,
    selectedBank,
    selectedMonth,
    recordYear,
    sheetSelection,
    firmBranchStation,
    assignedBranchMeta.name,
    assignedBranchMeta.id,
    isGlobalAdmin,
  ]);

  const isFtbBank = isFinanceTrustBank(selectedBank);
  const isOpbBank = isOpportunityBank(selectedBank);
  const isEstherOnlyTargetBank = isFtbBank || isOpbBank;
  const canImportCurrentBank = isEstherOnlyTargetBank
    ? canModifyFtbOrOpbMortgages(effectiveUser)
    : canImportMortgages;

  const { validRecords, invalidRecords } = useMemo(() => {
    const valid: any[] = [];
    const invalid: Array<{ record: any; rowNum: number; missing: string[] }> = [];
    parsedRecords.forEach((rec, idx) => {
      const rowNum = Number(rec?._sourceRowNumber || idx + 1);
      if (isFtbBank) {
        const normalizedFtbPrn = normalizeFtbPrnString(
          rec.prn ?? rec.PRN ?? rec.mortgage_no ?? rec.rim_no ?? ''
        );
        const ftbRow = {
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
        const check = validateFtbRequiredFields(ftbRow);
        if (check.errors.length > 0) {
          const missing: string[] = [];
          if (check.fieldErrors.borrower_name) missing.push('Borrower Name');
          invalid.push({ record: ftbRow, rowNum, missing });
        } else {
          valid.push(ftbRow);
        }
        return;
      }

      if (isOpbBank) {
        const borrower = String(rec.borrower_name ?? rec.client_name ?? '').trim();
        const normalizedOpbPrn = normalizeOpbPrnString(
          rec.prn ?? rec.PRN ?? rec.mortgage_no ?? rec.rim_no ?? ''
        );
        const opbRow = {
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
        const hasAnyData = Boolean(
          borrower ||
            normalizedOpbPrn ||
            String(rec.property_description || '').trim() ||
            Number(rec.loan_amount || 0) > 0
        );
        if (!hasAnyData) {
          invalid.push({ record: opbRow, rowNum, missing: ['Borrower Name'] });
        } else {
          valid.push(opbRow);
        }
        return;
      }

      const check = validateMortgageRequiredFields(rec);
      if (check.errors.length > 0) {
        const missing: string[] = [];
        if (check.fieldErrors.borrower_name) missing.push('Borrower Name');
        if (check.fieldErrors.mortgage_no) missing.push('Mortgage / RIM No.');
        invalid.push({ record: rec, rowNum, missing });
      } else {
        valid.push(rec);
      }
    });
    return { validRecords: valid, invalidRecords: invalid };
  }, [parsedRecords, isFtbBank, isOpbBank]);

  const previewRows = useMemo(() => {
    // Surface incomplete rows first so users immediately see highlighted validation issues
    const invalidPreview = invalidRecords.slice(0, 4).map((item) => ({
      rec: item.record,
      rowNum: item.rowNum,
      missing: item.missing,
    }));
    const remainingSlots = Math.max(0, 6 - invalidPreview.length);
    const validPreview = validRecords.slice(0, remainingSlots).map((rec, idx) => ({
      rec,
      rowNum: Number(rec?._sourceRowNumber || idx + 1),
      missing: [] as string[],
    }));
    return [...invalidPreview, ...validPreview];
  }, [validRecords, invalidRecords]);

  const handleFileLoad = useCallback(async (file: File) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setProgressMsg(null);
    setFileName(file.name);

    try {
      const wb = await MortgageService.readExcelWorkbook(file);
      setSheetNames(wb.sheetNames);
      setWorkbookExtractor(() => wb.extractRecords);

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
      setWorkbookExtractor(null);
      setSheetNames([]);
      setErrorMsg(err?.message || 'Could not read Excel file. Please ensure it is a valid .xlsx, .xls, or .csv workbook.');
    }
  }, [selectedMonth]);

  useEffect(() => {
    if (initialFile) {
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

    if (parsedRecords.length === 0) {
      setErrorMsg('No mortgage rows were detected in the selected sheet.');
      return;
    }

    if (validRecords.length === 0) {
      const requiredLabel = isFtbBank
        ? 'Borrower Name or PRN'
        : isOpbBank
        ? 'Borrower Name or row details'
        : 'Borrower Name or Mortgage / RIM No.';
      setErrorMsg(
        `Cannot import: all ${invalidRecords.length} detected row(s) are missing a required ${requiredLabel}. Please update the highlighted columns in your file and re-upload.`
      );
      return;
    }

    setImporting(true);
    setProgressMsg(`Importing ${validRecords.length} valid records into ${selectedBank} (${selectedMonth} ${recordYear})...`);

    try {
      const result = await MortgageService.importExcelMortgages(
        validRecords,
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
            ? `Saved ${result.count} of ${result.totalAttempted || parsedRecords.length} records, but ${result.failedCount} row(s) failed to sync.${failedSample ? ` ${failedSample}` : ''}`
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

          {/* Sheet Selector & Live Preview */}
          {sheetNames.length > 0 && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 space-y-3 shadow-2xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="font-bold text-slate-800 dark:text-slate-100 block tabular-nums">
                    Workbook Preview ({validRecords.length} valid{invalidRecords.length > 0 ? `, ${invalidRecords.length} incomplete` : ''} of {parsedRecords.length} rows)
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
                      disabled={importing}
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

              {invalidRecords.length > 0 && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-800 dark:text-rose-300 text-xs flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-semibold">
                      {invalidRecords.length} row(s) are missing required{' '}
                      {isFtbBank
                        ? 'Borrower Name or PRN'
                        : isOpbBank
                        ? 'row data'
                        : 'Borrower Name or Mortgage / RIM No.'}
                      .
                    </div>
                    <div className="text-[11px] opacity-90">
                      Incomplete rows (e.g. Row{' '}
                      {invalidRecords
                        .slice(0, 4)
                        .map((item) => `${item.rowNum} [${item.missing.join(', ')}]`)
                        .join('; ')}
                      {invalidRecords.length > 4 ? ` + ${invalidRecords.length - 4} more` : ''}) are highlighted below and will be blocked from saving.
                    </div>
                  </div>
                </div>
              )}

              {parsedRecords.length > 0 ? (
                <div className="w-full max-w-full overflow-x-auto overscroll-x-contain border border-slate-200/80 dark:border-slate-800 rounded-2xl">
                  <table className="w-full min-w-max text-left text-[11px] border-collapse">
                    <thead className="bg-slate-50/90 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-b border-slate-200/80 dark:border-slate-800">
                      <tr className="divide-x divide-slate-200/60 dark:divide-slate-800 whitespace-nowrap">
                        <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Row</th>
                        <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">
                          {isFtbBank ? 'Date of Instruction' : 'Date of Receipt'}
                        </th>
                        <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">Client / Borrower Name *</th>
                        <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">
                          {isFtbBank ? 'PRN *' : isOpbBank ? 'Reference / File No.' : 'Mortgage / RIM No. *'}
                        </th>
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
                      {previewRows.map(({ rec, rowNum, missing }, i) => {
                        const isInvalidRow = missing.length > 0;
                        const missingName = !isOpbBank && !String(rec.borrower_name || rec.client_name || '').trim();
                        const refValue = isFtbBank
                          ? String(rec.prn || rec.mortgage_no || rec.rim_no || '').trim()
                          : String(rec.mortgage_no || rec.rim_no || rec.prn || '').trim();
                        const missingRef = !isOpbBank && !refValue;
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
                                : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/50'
                            }`}
                          >
                            <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">{rowNum}</td>
                            <td className="py-2.5 px-3.5 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {displayDate ? String(displayDate).slice(0, 10) : '-'}
                            </td>
                            <td
                              className={`py-2.5 px-3.5 font-semibold whitespace-nowrap ${
                                missingName
                                  ? 'text-rose-700 dark:text-rose-300 bg-rose-100/80 dark:bg-rose-900/40'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {missingName ? 'Missing Borrower Name' : rec.borrower_name || rec.client_name || '-'}
                            </td>
                            <td
                              className={`py-2.5 px-3.5 font-mono tabular-nums whitespace-nowrap ${
                                missingRef
                                  ? 'text-rose-700 dark:text-rose-300 bg-rose-100/80 dark:bg-rose-900/40 font-semibold'
                                  : ''
                              }`}
                            >
                              {missingRef
                                ? isFtbBank
                                  ? 'Missing PRN'
                                  : 'Missing Mortgage / RIM No.'
                                : refValue || '-'}
                            </td>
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
                      })}
                    </tbody>
                  </table>
                  {parsedRecords.length > previewRows.length && (
                    <div className="bg-slate-50 dark:bg-slate-800/60 px-3 py-1.5 text-[11px] text-slate-500 dark:text-slate-400 border-t border-slate-200/80 dark:border-slate-800 tabular-nums">
                      + {parsedRecords.length - previewRows.length} more rows detected ({validRecords.length} valid ready to import)
                    </div>
                  )}
                </div>
              ) : (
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
              disabled={importing || validRecords.length === 0 || !canImportCurrentBank}
              className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold shadow-xs disabled:opacity-50 transition flex items-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>
                {importing
                  ? 'Importing Records...'
                  : validRecords.length > 0
                  ? invalidRecords.length > 0
                    ? `Import ${validRecords.length} Valid Records (${invalidRecords.length} Skipped)`
                    : `Import ${validRecords.length} Records to ${selectedMonth}`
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
