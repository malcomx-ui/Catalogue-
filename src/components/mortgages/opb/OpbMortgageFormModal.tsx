import React, { useState, useMemo, useEffect } from 'react';
import {
  OpbMortgageService,
  OpbMortgageRecord,
  OPB_BANK_NAME,
  OPB_TYPE_OF_MORTGAGE_OPTIONS,
  OPB_PAYMENT_STATUS_OPTIONS,
  PRN_PAYMENT_STATUS_OPTIONS,
  OpbPaymentStatus,
  PrnPaymentStatus,
  extractRecordPrnStatus,
  normalizeOpbTypeOfMortgage,
  normalizeOpbPaymentStatus,
  normalizePrnPaymentStatus,
  normalizeOpbPrnString,
  resolveEffectivePrnStatus,
  splitOpbPrns,
} from '../../../services/opbMortgageService';
import {
  getEffectiveUser,
  isUserAdmin,
  isStrictSuperAdmin,
  canModifyFtbOrOpbMortgages,
  resolveBranchMeta,
} from '../../../lib/supabase';
import { showCleanMessage } from '../../../utils/notification';
import {
  canonicalizeBankBranch,
  derivePeriodFromInstructionDate,
  mergeDistinctBankBranches,
} from '../../../utils/mortgagePeriod';
import { formatMortgageDuplicateMessage } from '../../../utils/mortgageDuplicate';
import {
  MortgagePaymentHistoryEntry,
  computeDueBalance,
  deriveStrictPaymentStatusFromAmounts,
  extractRecordPaymentHistory,
  getLatestPaymentDate,
  reconcilePaymentHistoryOnSave,
} from '../../../utils/mortgagePayment';
import { PartialPaymentTracker } from '../shared/PartialPaymentTracker';
import {
  DEFAULT_FIRM_BRANCHES,
  canUserAccessMortgageBank,
} from '../banks/bankConfigs';
import {
  Building2,
  X,
  AlertCircle,
  CheckCircle2,
  Calendar,
  Calculator,
  FileText,
  Receipt,
  Loader2,
} from 'lucide-react';

const AVAILABLE_LENDING_BANKS = [
  'Centenary Bank',
  'Finance Trust',
  'Rushere SACCO',
  'Opportunity Bank',
  'I&M Bank',
  'Bank of Baroda',
  'KCB',
];

export interface OpbMortgageFormModalProps {
  initialRecord?: OpbMortgageRecord | any;
  existingBankBranches?: string[];
  allowBankSelection?: boolean;
  onBankChange?: (bankName: string) => void;
  defaultMonth?: string;
  currentUser?: any;
  onClose: () => void;
  onSuccess: (
    savedRecord?: OpbMortgageRecord,
    meta?: { cloudSaved?: boolean; cloudError?: string }
  ) => void;
}

const ADD_NEW_BANK_BRANCH_VALUE = '__add_new_bank_branch__';

const cleanFloat = (val: string | number | undefined | null): number => {
  if (val === null || val === undefined || val === '') return 0.0;
  if (typeof val === 'number') return Number.isNaN(val) ? 0.0 : val;
  const cleaned = String(val).replace(/,/g, '').trim();
  const parsed = parseFloat(cleaned);
  return Number.isNaN(parsed) ? 0.0 : parsed;
};

const toNumericInputString = (val: any): string => {
  if (val === null || val === undefined || val === '') return '';
  const num = Number(val);
  return Number.isFinite(num) && num !== 0 ? String(num) : '';
};

const isPresetMortgageType = (val: string): boolean =>
  (OPB_TYPE_OF_MORTGAGE_OPTIONS as readonly string[]).includes(val);

export const OpbMortgageFormModal: React.FC<OpbMortgageFormModalProps> = ({
  initialRecord,
  existingBankBranches,
  allowBankSelection = false,
  onBankChange,
  currentUser,
  onClose,
  onSuccess,
}) => {
  const isEditMode = Boolean(initialRecord?.id);
  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const isStrictSuper = isStrictSuperAdmin(effectiveUser);
  const isGlobalAdmin = isUserAdmin(effectiveUser);

  const visibleBanks = useMemo(
    () => AVAILABLE_LENDING_BANKS.filter((b) => canUserAccessMortgageBank(effectiveUser, b)),
    [effectiveUser]
  );

  const assignedBranchMeta = useMemo(
    () =>
      resolveBranchMeta(
        effectiveUser?.branchId || currentUser?.branchId,
        effectiveUser?.branchName || currentUser?.branchName
      ),
    [
      effectiveUser?.branchId,
      effectiveUser?.branchName,
      currentUser?.branchId,
      currentUser?.branchName,
    ]
  );
  const assignedBranchLabel =
    effectiveUser?.branchName || currentUser?.branchName || assignedBranchMeta.name;

  const canModifyRecord = useMemo(
    () => canModifyFtbOrOpbMortgages(effectiveUser),
    [effectiveUser]
  );
  const canChooseFirmBranch = isGlobalAdmin || canModifyRecord;

  const initialFirmBranch = useMemo(() => {
    if (isEditMode) {
      const rawName =
        initialRecord?.firm_branch_station ||
        initialRecord?.branch_name ||
        initialRecord?.branchName ||
        '';
      const rawId = initialRecord?.branch_id || initialRecord?.branchId || '';
      if (rawName) return String(rawName).trim();
      if (rawId) return resolveBranchMeta(String(rawId), '').name;
    }
    return assignedBranchLabel;
  }, [isEditMode, initialRecord, assignedBranchLabel]);

  const firmBranchOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    DEFAULT_FIRM_BRANCHES.forEach((b) => map.set(b.name.toLowerCase(), b));
    [assignedBranchLabel, initialFirmBranch].forEach((label) => {
      const clean = String(label || '').trim();
      if (clean && !map.has(clean.toLowerCase())) {
        map.set(clean.toLowerCase(), {
          id: resolveBranchMeta(undefined, clean).id,
          name: clean,
        });
      }
    });
    return Array.from(map.values());
  }, [assignedBranchLabel, initialFirmBranch]);

  // Section 1: Basic File Particulars & Instruction
  const [dateOfReceipt, setDateOfReceipt] = useState<string>(() =>
    initialRecord?.date_of_instruction || initialRecord?.date_of_receipt
      ? String(initialRecord?.date_of_instruction || initialRecord?.date_of_receipt).slice(0, 10)
      : new Date().toISOString().slice(0, 10)
  );
  const derivedPeriod = useMemo(
    () =>
      derivePeriodFromInstructionDate(
        dateOfReceipt,
        dateOfReceipt,
        initialRecord?.month_sheet,
        initialRecord?.record_year
      ),
    [dateOfReceipt, initialRecord?.month_sheet, initialRecord?.record_year]
  );
  const [savedBankBranches, setSavedBankBranches] = useState<string[]>(() =>
    mergeDistinctBankBranches(
      existingBankBranches,
      OpbMortgageService.getKnownBankBranches(),
      [initialRecord?.bank_branch_station]
    )
  );
  const [bankBranchStation, setBankBranchStation] = useState<string>(() =>
    canonicalizeBankBranch(
      initialRecord?.bank_branch_station ?? '',
      mergeDistinctBankBranches(
        existingBankBranches,
        OpbMortgageService.getKnownBankBranches()
      )
    )
  );
  const [isAddingNewBankBranch, setIsAddingNewBankBranch] = useState<boolean>(() => {
    const initialKnown = mergeDistinctBankBranches(
      existingBankBranches,
      OpbMortgageService.getKnownBankBranches(),
      [initialRecord?.bank_branch_station]
    );
    return initialKnown.length === 0;
  });

  useEffect(() => {
    if (existingBankBranches && existingBankBranches.length > 0) {
      setSavedBankBranches((prev) =>
        mergeDistinctBankBranches(prev, existingBankBranches, [initialRecord?.bank_branch_station])
      );
    }
  }, [existingBankBranches, initialRecord?.bank_branch_station]);

  useEffect(() => {
    let active = true;
    OpbMortgageService.fetchKnownBankBranches(effectiveUser)
      .then((fetched) => {
        if (!active || fetched.length === 0) return;
        setSavedBankBranches((prev) => {
          const merged = mergeDistinctBankBranches(prev, fetched, [
            initialRecord?.bank_branch_station,
          ]);
          if (merged.length > 0) {
            setBankBranchStation((cur) => (cur ? canonicalizeBankBranch(cur, merged) : cur));
            setIsAddingNewBankBranch((cur) => (cur && !bankBranchStation ? false : cur));
          }
          return merged;
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [effectiveUser]);

  const [firmBranchStation, setFirmBranchStation] = useState<string>(() => initialFirmBranch);
  const [prn, setPrn] = useState<string>(() => normalizeOpbPrnString(initialRecord?.prn ?? ''));
  const [borrowerName, setBorrowerName] = useState<string>(() =>
    String(initialRecord?.borrower_name ?? initialRecord?.client_name ?? '').trim()
  );
  const [propertyDescription, setPropertyDescription] = useState<string>(() =>
    String(initialRecord?.property_description ?? '').trim()
  );
  const [loanAmount, setLoanAmount] = useState<string>(() =>
    toNumericInputString(initialRecord?.loan_amount)
  );

  // Type of mortgage (immediately after Loan Amount)
  const initialMortgageType = normalizeOpbTypeOfMortgage(initialRecord?.type_of_mortgage ?? '');
  const [typeOfMortgage, setTypeOfMortgage] = useState<string>(initialMortgageType);
  const [isCustomMortgageType, setIsCustomMortgageType] = useState<boolean>(
    () => !isPresetMortgageType(initialMortgageType)
  );

  // Section 2: Statutory Fees & Registry Disbursements
  const [stampDuty, setStampDuty] = useState<string>(() =>
    toNumericInputString(initialRecord?.stamp_duty)
  );
  const [extraCopies, setExtraCopies] = useState<string>(() =>
    toNumericInputString(initialRecord?.extra_copies)
  );
  const [registrationFee, setRegistrationFee] = useState<string>(() =>
    toNumericInputString(initialRecord?.registration_fee)
  );
  const [otherFees, setOtherFees] = useState<string>(() =>
    toNumericInputString(initialRecord?.other_fees)
  );
  const [bankCharges, setBankCharges] = useState<string>(() =>
    toNumericInputString(initialRecord?.bank_charges)
  );
  const [transport, setTransport] = useState<string>(() =>
    toNumericInputString(initialRecord?.transport)
  );
  const [manualDisbursements, setManualDisbursements] = useState<string>(() =>
    toNumericInputString(initialRecord?.total_disbursements)
  );
  const [autoCalcDisbursements, setAutoCalcDisbursements] = useState<boolean>(() => {
    if (!initialRecord?.id) return true;
    const storedTotal = cleanFloat(initialRecord?.total_disbursements);
    const itemizedSum =
      cleanFloat(initialRecord?.stamp_duty) +
      cleanFloat(initialRecord?.extra_copies) +
      cleanFloat(initialRecord?.registration_fee) +
      cleanFloat(initialRecord?.other_fees) +
      cleanFloat(initialRecord?.bank_charges) +
      cleanFloat(initialRecord?.transport);
    return !(storedTotal > 0 && Math.abs(storedTotal - itemizedSum) > 0.001);
  });

  // Section 3: Legal Fees, VAT 18%, Grand Total, Amount Paid & Status of Payment
  const [legalFees, setLegalFees] = useState<string>(() =>
    toNumericInputString(initialRecord?.legal_fees)
  );
  const [manualVat, setManualVat] = useState<string>(() =>
    toNumericInputString(initialRecord?.vat_18)
  );
  const [autoCalcVat, setAutoCalcVat] = useState<boolean>(() => {
    if (!initialRecord?.id) return true;
    const storedVat = cleanFloat(initialRecord?.vat_18);
    const expectedVat = Math.round(cleanFloat(initialRecord?.legal_fees) * 0.18);
    return !(storedVat > 0 && Math.abs(storedVat - expectedVat) > 0.001);
  });
  const [manualGrandTotal, setManualGrandTotal] = useState<string>(() =>
    toNumericInputString(initialRecord?.grand_total)
  );
  const [autoCalcGrandTotal, setAutoCalcGrandTotal] = useState<boolean>(() => {
    if (!initialRecord?.id) return true;
    const storedGrand = cleanFloat(initialRecord?.grand_total);
    const expectedGrand =
      cleanFloat(initialRecord?.total_disbursements) +
      cleanFloat(initialRecord?.legal_fees) +
      cleanFloat(initialRecord?.vat_18);
    return !(storedGrand > 0 && Math.abs(storedGrand - expectedGrand) > 0.001);
  });
  const [amountPaid, setAmountPaid] = useState<string>(() =>
    toNumericInputString(initialRecord?.amount_paid)
  );
  const [paymentHistory, setPaymentHistory] = useState<MortgagePaymentHistoryEntry[]>(() =>
    extractRecordPaymentHistory(initialRecord)
  );
  const [paymentHistoryTouched, setPaymentHistoryTouched] = useState<boolean>(false);

  useEffect(() => {
    if (paymentHistoryTouched) return;
    const hydrated = extractRecordPaymentHistory(initialRecord);
    if (hydrated.length > 0) {
      setPaymentHistory(hydrated);
    }
  }, [initialRecord?.id, initialRecord?.metadata, paymentHistoryTouched]);

  const [statusOfPayment, setStatusOfPayment] = useState<OpbPaymentStatus>(() =>
    normalizeOpbPaymentStatus(
      initialRecord?.status_of_payment ?? initialRecord?.payment_status,
      cleanFloat(initialRecord?.amount_paid),
      cleanFloat(initialRecord?.grand_total),
      initialRecord?.date_of_payment
    )
  );
  const [prnStatus, setPrnStatus] = useState<PrnPaymentStatus>(() =>
    resolveEffectivePrnStatus(initialRecord?.prn, extractRecordPrnStatus(initialRecord))
  );
  const hasValidPrn = useMemo(() => Boolean(normalizeOpbPrnString(prn)), [prn]);

  // Section 4: Settlement Dates & Comments
  const [dateOfPayment, setDateOfPayment] = useState<string>(() =>
    initialRecord?.date_of_payment ? String(initialRecord.date_of_payment).slice(0, 10) : ''
  );
  const [dateOfReturn, setDateOfReturn] = useState<string>(() =>
    initialRecord?.date_of_return ? String(initialRecord.date_of_return).slice(0, 10) : ''
  );
  const [comments, setComments] = useState<string>(() =>
    String(
      initialRecord?.comments ||
        initialRecord?.remarks ||
        initialRecord?.comments_remarks ||
        initialRecord?.notes ||
        initialRecord?.metadata?.comments ||
        initialRecord?.metadata?.remarks ||
        ''
    ).trim()
  );

  // UI feedback state
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ borrower_name?: string; prn?: string }>({});

  const calculatedDisbursements = useMemo(() => {
    return (
      cleanFloat(stampDuty) +
      cleanFloat(extraCopies) +
      cleanFloat(registrationFee) +
      cleanFloat(otherFees) +
      cleanFloat(bankCharges) +
      cleanFloat(transport)
    );
  }, [stampDuty, extraCopies, registrationFee, otherFees, bankCharges, transport]);

  const effectiveTotalDisbursements = autoCalcDisbursements
    ? calculatedDisbursements
    : cleanFloat(manualDisbursements);

  const calculatedVat = useMemo(() => {
    return Math.round(cleanFloat(legalFees) * 0.18);
  }, [legalFees]);

  const effectiveVat = autoCalcVat ? calculatedVat : cleanFloat(manualVat);

  const calculatedGrandTotal = useMemo(() => {
    return effectiveTotalDisbursements + cleanFloat(legalFees) + effectiveVat;
  }, [effectiveTotalDisbursements, legalFees, effectiveVat]);

  const effectiveGrandTotal = autoCalcGrandTotal
    ? calculatedGrandTotal
    : cleanFloat(manualGrandTotal);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!canModifyRecord) {
      const msg =
        'View-Only Access: Only Super Admin or Esther Jean is authorized to create, edit, or delete Opportunity Bank records.';
      setErrorMessage(msg);
      showCleanMessage(msg, 'warning');
      return;
    }

    const trimmedBorrower = borrowerName.trim();
    const trimmedPrn = normalizeOpbPrnString(prn);
    const nextFieldErrors: { borrower_name?: string; prn?: string } = {};
    if (!trimmedBorrower) {
      nextFieldErrors.borrower_name = 'Client / Borrower Name is required.';
    }
    setFieldErrors(nextFieldErrors);
    if (Object.keys(nextFieldErrors).length > 0) {
      setErrorMessage(Object.values(nextFieldErrors).join(' '));
      return;
    }

    const effectiveFirmBranchName = canChooseFirmBranch
      ? firmBranchStation.trim() || assignedBranchLabel
      : assignedBranchLabel;
    const effectiveFirmMeta = resolveBranchMeta(
      !canChooseFirmBranch ? assignedBranchMeta.id : undefined,
      effectiveFirmBranchName
    );

    setLoading(true);

    const resolvedAmountPaid = cleanFloat(amountPaid);
    const reconciledHistory = reconcilePaymentHistoryOnSave({
      existingHistory: paymentHistory,
      previousAmountPaid: cleanFloat(initialRecord?.amount_paid),
      previousDateOfPayment: initialRecord?.date_of_payment,
      nextAmountPaid: resolvedAmountPaid,
      grandTotal: effectiveGrandTotal,
      dateOfPayment: dateOfPayment || '',
      recordedBy: currentUser?.name || effectiveUser?.name || '',
    });
    const syncedDateOfPayment =
      dateOfPayment || getLatestPaymentDate(reconciledHistory, '');
    const resolvedDueBalance = computeDueBalance(effectiveGrandTotal, resolvedAmountPaid);
    const amountPaidChanged =
      Math.abs(resolvedAmountPaid - cleanFloat(initialRecord?.amount_paid)) > 0.001 ||
      paymentHistoryTouched;
    const normalizedPaymentStatus = amountPaidChanged
      ? deriveStrictPaymentStatusFromAmounts(resolvedAmountPaid, effectiveGrandTotal)
      : normalizeOpbPaymentStatus(
          statusOfPayment,
          resolvedAmountPaid,
          effectiveGrandTotal,
          syncedDateOfPayment
        );
    const resolvedMortgageType = normalizeOpbTypeOfMortgage(typeOfMortgage);

    const effectiveInstructionDate = dateOfReceipt || new Date().toISOString().slice(0, 10);
    const submitPeriod = derivePeriodFromInstructionDate(
      effectiveInstructionDate,
      effectiveInstructionDate,
      initialRecord?.month_sheet,
      initialRecord?.record_year
    );
    const existingMeta =
      initialRecord?.metadata && typeof initialRecord.metadata === 'object'
        ? initialRecord.metadata
        : {};

    const payload: Record<string, any> = {
      bank_name: OPB_BANK_NAME,
      record_year: submitPeriod.record_year || new Date().getFullYear(),
      month_sheet: submitPeriod.month_sheet,
      date_of_instruction: effectiveInstructionDate,
      date_of_receipt: effectiveInstructionDate,
      bank_branch_station: canonicalizeBankBranch(bankBranchStation, savedBankBranches),
      firm_branch_station: effectiveFirmBranchName,
      branch_id: effectiveFirmMeta.id,
      branch_name: effectiveFirmBranchName,
      prn: trimmedPrn,
      borrower_name: trimmedBorrower,
      property_description: propertyDescription.trim(),
      loan_amount: cleanFloat(loanAmount),
      type_of_mortgage: resolvedMortgageType,
      stamp_duty: cleanFloat(stampDuty),
      extra_copies: cleanFloat(extraCopies),
      registration_fee: cleanFloat(registrationFee),
      other_fees: cleanFloat(otherFees),
      bank_charges: cleanFloat(bankCharges),
      transport: cleanFloat(transport),
      total_disbursements: effectiveTotalDisbursements,
      legal_fees: cleanFloat(legalFees),
      vat_18: effectiveVat,
      grand_total: effectiveGrandTotal,
      amount_paid: resolvedAmountPaid,
      due_balance: resolvedDueBalance,
      status_of_payment: normalizedPaymentStatus,
      prn_status: resolveEffectivePrnStatus(trimmedPrn, prnStatus),
      date_of_payment: syncedDateOfPayment,
      date_of_return: dateOfReturn || '',
      comments: comments.trim(),
      department: initialRecord?.department || 'Banking & Securities',
      assigned_lawyer_name:
        initialRecord?.assigned_lawyer_name || currentUser?.name || effectiveUser?.name || '',
      assigned_lawyer_id:
        initialRecord?.assigned_lawyer_id ||
        (currentUser?.id && !String(currentUser.id).startsWith('user-') ? currentUser.id : ''),
      metadata: {
        ...existingMeta,
        due_balance: resolvedDueBalance,
        status_of_payment: normalizedPaymentStatus,
        payment_history: reconciledHistory,
      },
    };

    try {
      const duplicateMatch = await OpbMortgageService.checkOpbDuplicate(
        payload,
        effectiveUser,
        isEditMode ? initialRecord.id : null
      );
      if (duplicateMatch) {
        const dupMsg = formatMortgageDuplicateMessage(duplicateMatch, 'Opportunity Bank (OPB)');
        setFieldErrors({
          borrower_name: 'An Opportunity Bank record with the same Client, Property Description, and PRN already exists.',
          prn: 'Matching Client, Property Description, and PRN already exist in Opportunity Bank.',
        });
        setErrorMessage(dupMsg);
        showCleanMessage(dupMsg, 'warning');
        return;
      }

      const res = isEditMode
        ? await OpbMortgageService.updateOpbMortgage(
            initialRecord.id,
            payload,
            effectiveUser,
            initialRecord
          )
        : await OpbMortgageService.insertOpbMortgage(payload, effectiveUser);

      if (!res.success) {
        if (res.isDuplicate && res.duplicateMatch) {
          setFieldErrors({
            borrower_name: 'An Opportunity Bank record with the same Client, Property Description, and PRN already exists.',
            prn: 'Matching Client, Property Description, and PRN already exist in Opportunity Bank.',
          });
        }
        setErrorMessage(res.error || 'Failed to save Opportunity Bank mortgage record.');
        return;
      }

      if (res.cloudSaved) {
        setSuccessMessage(
          isEditMode
            ? 'Opportunity Bank record updated and synced to central database.'
            : 'Opportunity Bank record saved and synced to central database.'
        );
        onSuccess(res.data || ({ ...payload, id: initialRecord?.id || '' } as OpbMortgageRecord), {
          cloudSaved: true,
        });
        setTimeout(() => {
          onClose();
        }, 400);
      } else {
        setSuccessMessage(
          isEditMode
            ? 'Opportunity Bank record updated in the firm register (central database sync pending collection setup).'
            : 'Opportunity Bank record saved to the firm register (central database sync pending collection setup).'
        );
        onSuccess(res.data || ({ ...payload, id: initialRecord?.id || '' } as OpbMortgageRecord), {
          cloudSaved: false,
          cloudError: res.cloudError,
        });
        setTimeout(() => {
          onClose();
        }, 600);
      }
    } catch (err: any) {
      console.error('[OpbMortgageFormModal] Save error:', err);
      setErrorMessage(err?.message || 'Failed to save Opportunity Bank mortgage record.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-4xl max-h-[94vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Modal Header */}
        <div className="bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 px-6 py-4 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600/30 border border-blue-400/40 flex items-center justify-center text-blue-300">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/20 text-blue-300 border border-blue-400/30">
                  Opportunity Bank (OPB)
                </span>
                {isEditMode && (
                  <span className="text-[11px] text-slate-300">
                    {`PRN: ${prn || 'N/A'}`}
                  </span>
                )}
              </div>
              <h2 className="text-base font-bold text-white tracking-wide mt-0.5">
                {isEditMode
                  ? 'Edit Opportunity Bank Mortgage Record'
                  : 'New Opportunity Bank Mortgage Registration'}
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Feedback Alerts */}
        {!canModifyRecord && (
          <div className="mx-6 mt-4 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-300 font-medium">
            View-Only Mode: Only Super Admin or Esther Jean is authorized to create, edit, or delete Opportunity Bank records.
          </div>
        )}
        {errorMessage && (
          <div className="mx-6 mt-4 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 flex items-center gap-2.5 text-xs text-rose-800 dark:text-rose-300">
            <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}
        {successMessage && (
          <div className="mx-6 mt-4 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-center gap-2.5 text-xs text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>{successMessage}</span>
          </div>
        )}

        {/* Form Content */}
        <form onSubmit={handleSubmit} className="p-6 space-y-5 overflow-y-auto flex-1 text-xs">
          <fieldset disabled={!canModifyRecord} className="space-y-5">
            {allowBankSelection && onBankChange && !isEditMode && (
              <div className="bg-blue-50/60 dark:bg-blue-950/30 p-5 rounded-2xl border border-blue-100 dark:border-blue-900/60">
                <label className="block font-bold text-blue-900 dark:text-blue-200 mb-1 leading-snug">
                  Lending Bank / SACCO <span className="text-rose-500">*</span>
                </label>
                <select
                  name="bank_name"
                  required
                  value={OPB_BANK_NAME}
                  onChange={(e) => onBankChange(e.target.value)}
                  className="w-full text-left bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg px-3 py-2 text-sm text-blue-950 dark:text-blue-100 font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none"
                >
                  {visibleBanks.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Section 1: Basic File Particulars & Receipt */}
            <div className="bg-slate-50 dark:bg-slate-800/50 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3.5">
              <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-100 font-bold uppercase tracking-wider text-[11px]">
                <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>1. Basic File Particulars &amp; Receipt</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3.5 items-start">
                {/* 1. date_of_instruction */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Date of Instruction <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="date"
                    name="date_of_instruction"
                    required
                    value={dateOfReceipt}
                    onChange={(e) => setDateOfReceipt(e.target.value)}
                    className="w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 font-medium tabular-nums focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
                    {derivedPeriod.month_sheet && derivedPeriod.record_year
                      ? `Period: ${derivedPeriod.month_sheet} ${derivedPeriod.record_year}`
                      : 'Month & year derived automatically'}
                  </p>
                </div>

                {/* 2a. bank_branch_station */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Bank Branch Station
                  </label>
                  {savedBankBranches.length > 0 && (
                    <select
                      name="bank_branch_station_select"
                      aria-label="Select Bank Branch Station"
                      value={
                        isAddingNewBankBranch
                          ? ADD_NEW_BANK_BRANCH_VALUE
                          : canonicalizeBankBranch(bankBranchStation, savedBankBranches)
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === ADD_NEW_BANK_BRANCH_VALUE) {
                          setIsAddingNewBankBranch(true);
                          setBankBranchStation('');
                        } else {
                          setIsAddingNewBankBranch(false);
                          setBankBranchStation(val);
                        }
                      }}
                      className="w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 font-medium focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    >
                      <option value="">-- Select Bank Branch --</option>
                      {savedBankBranches.map((branchLabel) => (
                        <option key={branchLabel} value={branchLabel}>
                          {branchLabel}
                        </option>
                      ))}
                      <option value={ADD_NEW_BANK_BRANCH_VALUE}>+ Add new Bank Branch...</option>
                    </select>
                  )}
                  {(isAddingNewBankBranch || savedBankBranches.length === 0) && (
                    <>
                      <input
                        type="text"
                        name="bank_branch_station"
                        list="opb-bank-branch-options"
                        placeholder="e.g. Nansana, Kampala Road..."
                        value={bankBranchStation}
                        onChange={(e) => setBankBranchStation(e.target.value)}
                        onBlur={() =>
                          setBankBranchStation((cur) =>
                            canonicalizeBankBranch(cur, savedBankBranches)
                          )
                        }
                        className={`${
                          savedBankBranches.length > 0 ? 'mt-2 ' : ''
                        }w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none`}
                      />
                      <datalist id="opb-bank-branch-options">
                        {savedBankBranches.map((branchLabel) => (
                          <option key={branchLabel} value={branchLabel} />
                        ))}
                      </datalist>
                    </>
                  )}
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
                    {savedBankBranches.length > 0
                      ? 'Select a saved branch or add a new one (saved for future reuse)'
                      : 'Entered branch will be saved for uniform filter reuse'}
                  </p>
                </div>

                {/* 2b. firm_branch_station */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    MK Firm Branch (MK Office)
                  </label>
                  {canChooseFirmBranch ? (
                    <select
                      name="firm_branch_station"
                      value={firmBranchStation}
                      onChange={(e) => setFirmBranchStation(e.target.value)}
                      className="w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 font-medium focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    >
                      {firmBranchOptions.map((b) => (
                        <option key={b.id} value={b.name}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      name="firm_branch_station"
                      value={assignedBranchLabel}
                      disabled
                      readOnly
                      className="w-full text-left border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-400 font-medium cursor-not-allowed"
                    />
                  )}
                  <p
                    className={`text-[10px] mt-1 leading-snug ${
                      !canChooseFirmBranch
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {!canChooseFirmBranch
                      ? `Locked to your MK office: ${assignedBranchLabel}`
                      : 'MK Advocates office processing instructions'}
                  </p>
                </div>

                {/* 4. prn */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    PRN
                  </label>
                  <input
                    type="text"
                    name="prn"
                    placeholder="e.g. 2260019482710"
                    value={prn}
                    onChange={(e) => {
                      const nextPrn = e.target.value;
                      const hadValidPrn = Boolean(normalizeOpbPrnString(prn));
                      const hasNextValidPrn = Boolean(normalizeOpbPrnString(nextPrn));
                      setPrn(nextPrn);
                      if (!hasNextValidPrn) {
                        setPrnStatus('Unverified');
                      } else if (!hadValidPrn && hasNextValidPrn) {
                        setPrnStatus('Verified');
                      }
                      if (fieldErrors.prn) {
                        setFieldErrors((prev) => ({ ...prev, prn: undefined }));
                      }
                    }}
                    aria-invalid={Boolean(fieldErrors.prn)}
                    className={`w-full text-left bg-white dark:bg-slate-900 border rounded-lg px-3 py-2 font-mono tabular-nums text-slate-800 dark:text-slate-100 focus:ring-2 focus:outline-none ${
                      fieldErrors.prn
                        ? 'border-rose-500 ring-1 ring-rose-400 focus:ring-rose-500'
                        : 'border-slate-300 dark:border-slate-700 focus:ring-blue-500'
                    }`}
                  />
                  {fieldErrors.prn && (
                    <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-1 font-medium leading-snug">
                      {fieldErrors.prn}
                    </p>
                  )}
                  {!fieldErrors.prn && splitOpbPrns(prn).length > 1 && (
                    <p className="text-[10px] text-slate-600 dark:text-slate-400 mt-1 leading-snug whitespace-normal break-words">
                      Separated PRNs:{' '}
                      <span className="font-mono tabular-nums text-blue-700 dark:text-blue-300">
                        {splitOpbPrns(prn).join(', ')}
                      </span>
                    </p>
                  )}
                </div>

                {/* 3. borrower_name */}
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Client / Borrower Name <span className="text-rose-500">* (Required)</span>
                  </label>
                  <input
                    type="text"
                    name="borrower_name"
                    required
                    placeholder="Borrower / Mortgagor full legal name"
                    value={borrowerName}
                    onChange={(e) => {
                      setBorrowerName(e.target.value);
                      if (fieldErrors.borrower_name) {
                        setFieldErrors((prev) => ({ ...prev, borrower_name: undefined }));
                      }
                    }}
                    aria-invalid={Boolean(fieldErrors.borrower_name)}
                    className={`w-full text-left bg-white dark:bg-slate-900 border rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:outline-none ${
                      fieldErrors.borrower_name
                        ? 'border-rose-500 ring-1 ring-rose-400 focus:ring-rose-500'
                        : 'border-slate-300 dark:border-slate-700 focus:ring-blue-500'
                    }`}
                  />
                  {fieldErrors.borrower_name && (
                    <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-1 font-medium leading-snug">
                      {fieldErrors.borrower_name}
                    </p>
                  )}
                </div>

                {/* 6. loan_amount */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Loan Amount (UGX)
                  </label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-2.5 text-slate-400 font-mono text-[10px]">
                      UGX
                    </span>
                    <input
                      type="number"
                      name="loan_amount"
                      min="0"
                      step="any"
                      placeholder="0"
                      value={loanAmount}
                      onChange={(e) => setLoanAmount(e.target.value)}
                      className="w-full text-right bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg pl-10 pr-3 py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100 font-bold focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>
                </div>

                {/* type_of_mortgage (immediately after Loan Amount) */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Type of mortgage
                  </label>
                  <select
                    name="type_of_mortgage_preset"
                    value={isCustomMortgageType ? '' : typeOfMortgage}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) {
                        setIsCustomMortgageType(true);
                        if (isPresetMortgageType(typeOfMortgage)) {
                          setTypeOfMortgage('');
                        }
                      } else {
                        setIsCustomMortgageType(false);
                        setTypeOfMortgage(val);
                      }
                    }}
                    className="w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-medium focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  >
                    <option value="">-- Other / Custom Type --</option>
                    {OPB_TYPE_OF_MORTGAGE_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  {isCustomMortgageType && (
                    <input
                      type="text"
                      name="type_of_mortgage"
                      placeholder="Specify type of mortgage..."
                      value={typeOfMortgage}
                      onChange={(e) => setTypeOfMortgage(e.target.value)}
                      className="mt-2 w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  )}
                </div>

                {/* prn_status */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    PRN Status
                  </label>
                  <select
                    name="prn_status"
                    aria-label="PRN Status"
                    value={hasValidPrn ? prnStatus || 'Verified' : 'Unverified'}
                    onChange={(e) =>
                      setPrnStatus(resolveEffectivePrnStatus(prn, e.target.value))
                    }
                    className="w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  >
                    {PRN_PAYMENT_STATUS_OPTIONS.map((opt) => (
                      <option key={opt} value={opt} disabled={!hasValidPrn && opt === 'Verified'}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  {!hasValidPrn && (
                    <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
                      Auto-set to Unverified when PRN is blank
                    </p>
                  )}
                </div>

                {/* 5. property_description */}
                <div className="sm:col-span-3">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Property Description / Description
                  </label>
                  <input
                    type="text"
                    name="property_description"
                    placeholder="e.g. Kyadondo Block 214 Plot 892 situated at Kyanja..."
                    value={propertyDescription}
                    onChange={(e) => setPropertyDescription(e.target.value)}
                    className="w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* Section 2: Statutory Fees & Registry Disbursements */}
            <div className="bg-slate-50 dark:bg-slate-800/50 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-100 font-bold uppercase tracking-wider text-[11px]">
                  <Receipt className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  <span>2. Statutory Fees &amp; Registry Disbursements</span>
                </div>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] text-slate-600 dark:text-slate-300 select-none">
                  <input
                    type="checkbox"
                    checked={autoCalcDisbursements}
                    onChange={(e) => {
                      const nextChecked = e.target.checked;
                      if (!nextChecked && !manualDisbursements && calculatedDisbursements > 0) {
                        setManualDisbursements(String(calculatedDisbursements));
                      }
                      setAutoCalcDisbursements(nextChecked);
                    }}
                    className="rounded text-blue-600 focus:ring-blue-500"
                  />
                  <span>Auto-Sum Disbursements</span>
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 items-start">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Stamp Duty
                  </label>
                  <input
                    type="number"
                    name="stamp_duty"
                    min="0"
                    step="any"
                    placeholder="0"
                    value={stampDuty}
                    onChange={(e) => setStampDuty(e.target.value)}
                    className="w-full text-right bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Extra Copies
                  </label>
                  <input
                    type="number"
                    name="extra_copies"
                    min="0"
                    step="any"
                    placeholder="0"
                    value={extraCopies}
                    onChange={(e) => setExtraCopies(e.target.value)}
                    className="w-full text-right bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Registration
                  </label>
                  <input
                    type="number"
                    name="registration_fee"
                    min="0"
                    step="any"
                    placeholder="0"
                    value={registrationFee}
                    onChange={(e) => setRegistrationFee(e.target.value)}
                    className="w-full text-right bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Other
                  </label>
                  <input
                    type="number"
                    name="other_fees"
                    min="0"
                    step="any"
                    placeholder="0"
                    value={otherFees}
                    onChange={(e) => setOtherFees(e.target.value)}
                    className="w-full text-right bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Bank Charges
                  </label>
                  <input
                    type="number"
                    name="bank_charges"
                    min="0"
                    step="any"
                    placeholder="0"
                    value={bankCharges}
                    onChange={(e) => setBankCharges(e.target.value)}
                    className="w-full text-right bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Transport
                  </label>
                  <input
                    type="number"
                    name="transport"
                    min="0"
                    step="any"
                    placeholder="0"
                    value={transport}
                    onChange={(e) => setTransport(e.target.value)}
                    className="w-full text-right bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    13. Total Disbursements:
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      name="total_disbursements"
                      min="0"
                      step="any"
                      disabled={autoCalcDisbursements}
                      value={autoCalcDisbursements ? calculatedDisbursements : manualDisbursements}
                      onChange={(e) => setManualDisbursements(e.target.value)}
                      className={`w-36 text-right border rounded-lg px-3 py-1 font-mono tabular-nums font-bold ${
                        autoCalcDisbursements
                          ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-300'
                          : 'bg-white dark:bg-slate-900 border-blue-400 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500'
                      }`}
                    />
                    <span className="text-slate-500 dark:text-slate-400 font-mono text-[11px]">
                      UGX
                    </span>
                  </div>
                </div>
                {!autoCalcDisbursements && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-700 dark:text-amber-400">
                    <span>
                      {calculatedDisbursements === 0 && cleanFloat(manualDisbursements) > 0
                        ? 'Imported Total Disbursements preserved. Enter breakdown items above and enable Auto-Sum when ready.'
                        : `Itemized breakdown sum: UGX ${calculatedDisbursements.toLocaleString()}`}
                    </span>
                    {calculatedDisbursements > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setManualDisbursements(String(calculatedDisbursements));
                          setAutoCalcDisbursements(true);
                        }}
                        className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 hover:bg-amber-200 dark:hover:bg-amber-900/60 text-amber-900 dark:text-amber-200 font-semibold transition"
                      >
                        Apply Breakdown Sum
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Section 3: Legal Fees, VAT 18%, Grand Total & Amount Paid */}
            <div className="bg-slate-50 dark:bg-slate-800/50 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-100 font-bold uppercase tracking-wider text-[11px]">
                  <Calculator className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>3. Legal Fees, VAT 18%, Grand Total &amp; Amount Paid</span>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-slate-600 dark:text-slate-300 select-none">
                  <label className="inline-flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoCalcVat}
                      onChange={(e) => setAutoCalcVat(e.target.checked)}
                      className="rounded text-blue-600 focus:ring-blue-500"
                    />
                    <span>Auto 18% VAT</span>
                  </label>
                  <label className="inline-flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoCalcGrandTotal}
                      onChange={(e) => setAutoCalcGrandTotal(e.target.checked)}
                      className="rounded text-blue-600 focus:ring-blue-500"
                    />
                    <span>Auto Grand Total</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 items-start">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    14. Legal Fees (UGX)
                  </label>
                  <input
                    type="number"
                    name="legal_fees"
                    min="0"
                    step="any"
                    placeholder="0"
                    value={legalFees}
                    onChange={(e) => setLegalFees(e.target.value)}
                    className="w-full text-right bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100 font-medium focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    15. VAT 18% (UGX)
                  </label>
                  <input
                    type="number"
                    name="vat_18"
                    min="0"
                    step="any"
                    disabled={autoCalcVat}
                    value={autoCalcVat ? calculatedVat : manualVat}
                    onChange={(e) => setManualVat(e.target.value)}
                    className={`w-full text-right border rounded-lg px-3 py-2 font-mono tabular-nums font-medium focus:outline-none ${
                      autoCalcVat
                        ? 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        : 'bg-white dark:bg-slate-900 border-blue-400 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500'
                    }`}
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    16. Grand Total (UGX)
                  </label>
                  <input
                    type="number"
                    name="grand_total"
                    min="0"
                    step="any"
                    disabled={autoCalcGrandTotal}
                    value={autoCalcGrandTotal ? calculatedGrandTotal : manualGrandTotal}
                    onChange={(e) => setManualGrandTotal(e.target.value)}
                    className={`w-full text-right border rounded-lg px-3 py-2 font-mono tabular-nums font-bold focus:outline-none ${
                      autoCalcGrandTotal
                        ? 'bg-blue-900 text-white border-blue-800'
                        : 'bg-white dark:bg-slate-900 border-blue-400 text-blue-900 dark:text-blue-300 focus:ring-2 focus:ring-blue-500'
                    }`}
                  />
                </div>

                <div>
                  <label
                    htmlFor="opb-amount-paid"
                    className="block font-bold text-slate-900 dark:text-white mb-1 leading-snug"
                  >
                    Amount Paid (UGX)
                  </label>
                  <input
                    id="opb-amount-paid"
                    type="number"
                    name="amount_paid"
                    min="0"
                    step="any"
                    placeholder="0"
                    value={amountPaid}
                    onChange={(e) => {
                      setAmountPaid(e.target.value);
                      setStatusOfPayment(
                        deriveStrictPaymentStatusFromAmounts(
                          cleanFloat(e.target.value),
                          effectiveGrandTotal
                        )
                      );
                    }}
                    className="w-full text-right bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 font-mono tabular-nums font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <PartialPaymentTracker
                grandTotal={effectiveGrandTotal}
                amountPaid={cleanFloat(amountPaid)}
                dateOfPayment={dateOfPayment}
                paymentStatusLabel={statusOfPayment}
                paymentHistory={paymentHistory}
                disabled={!canModifyRecord}
                recordedBy={currentUser?.name || effectiveUser?.name || ''}
                onPaymentStateChange={(next) => {
                  setPaymentHistoryTouched(true);
                  setPaymentHistory(next.paymentHistory);
                  setAmountPaid(next.amountPaid > 0 ? String(next.amountPaid) : '');
                  setDateOfPayment(next.dateOfPayment);
                  setStatusOfPayment(
                    deriveStrictPaymentStatusFromAmounts(next.amountPaid, effectiveGrandTotal)
                  );
                }}
              />
            </div>

            {/* Section 4: Payment Status, Settlement Dates & Comments / Remarks */}
            <div className="bg-slate-50 dark:bg-slate-800/50 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3.5">
              <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-100 font-bold uppercase tracking-wider text-[11px]">
                <Calendar className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>4. Payment Status, Return Dates &amp; Comments / Remarks</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 items-start">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    Status of Payment
                  </label>
                  <select
                    name="status_of_payment"
                    value={statusOfPayment}
                    onChange={(e) => setStatusOfPayment(e.target.value as OpbPaymentStatus)}
                    className="w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  >
                    {OPB_PAYMENT_STATUS_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    17. Date of Payment
                  </label>
                  <input
                    type="date"
                    name="date_of_payment"
                    value={dateOfPayment}
                    onChange={(e) => setDateOfPayment(e.target.value)}
                    className="w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 tabular-nums focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    18. Date of Return
                  </label>
                  <input
                    type="date"
                    name="date_of_return"
                    value={dateOfReturn}
                    onChange={(e) => setDateOfReturn(e.target.value)}
                    className="w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 tabular-nums focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-3">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1 leading-snug">
                    19. Comments / Remarks
                  </label>
                  <textarea
                    name="comments"
                    rows={2}
                    placeholder="e.g. Cleared and returned to bank registry, pending stamp duty assessment, or file remarks..."
                    value={comments}
                    onChange={(e) => setComments(e.target.value)}
                    className="w-full text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none resize-y"
                  />
                </div>
              </div>
            </div>
          </fieldset>

          {/* Actions */}
          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200/80 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-4 py-2 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg font-medium transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !canModifyRecord}
              className="px-6 py-2 bg-[#0070F2] hover:bg-[#0057D2] text-white rounded-md font-semibold disabled:opacity-50 transition flex items-center gap-1.5"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {loading
                  ? 'Saving Record...'
                  : isEditMode
                    ? 'Save Changes'
                    : 'Save Opportunity Bank Record'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default OpbMortgageFormModal;
