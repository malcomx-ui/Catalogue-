import React, { useMemo, useState } from 'react';
import { Building2, X, AlertCircle, Loader2, Lock } from 'lucide-react';
import {
  MortgageService,
  DEFAULT_BANKS,
  MONTHS,
  normalizeMortgageStatus,
} from '../../../services/mortgageService';
import {
  getEffectiveUser,
  isStrictSuperAdmin,
  canUserModifyMortgage,
  resolveBranchMeta,
} from '../../../lib/supabase';
import { showCleanMessage } from '../../../utils/notification';
import { FtbMortgageService } from '../../../services/ftbMortgageService';
import { OpbMortgageService } from '../../../services/opbMortgageService';
import { isSuperAdminOnlyBank, isFinanceTrustBank, isOpportunityBank } from './bankConfigs';
import {
  getBankFormSchema,
  BankFormFieldDefinition,
} from './bankFormSchemas';
import { OpbMortgageFormModal } from '../opb/OpbMortgageFormModal';

export interface BlankBankMortgageFormProps {
  bankName: string;
  initialRecord?: any;
  allowBankSelection?: boolean;
  onBankChange?: (bankName: string) => void;
  defaultMonth?: string;
  currentUser?: any;
  onClose: () => void;
  onSuccess: (
    savedRecord?: any,
    meta?: { cloudSaved?: boolean; cloudError?: string }
  ) => void;
}

export const BlankBankMortgageForm: React.FC<BlankBankMortgageFormProps> = ({
  bankName,
  initialRecord,
  allowBankSelection = false,
  onBankChange,
  defaultMonth,
  currentUser,
  onClose,
  onSuccess,
}) => {
  if (isOpportunityBank(bankName)) {
    return (
      <OpbMortgageFormModal
        key={initialRecord?.id ? `opb-edit-${initialRecord.id}` : 'opb-add-direct'}
        initialRecord={initialRecord}
        allowBankSelection={allowBankSelection}
        onBankChange={onBankChange}
        defaultMonth={defaultMonth}
        currentUser={currentUser}
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );
  }

  const isEditMode = Boolean(initialRecord?.id);
  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const isStrictSuper = isStrictSuperAdmin(effectiveUser);
  const visibleBanks = useMemo(
    () => DEFAULT_BANKS.filter((b) => isStrictSuper || !isSuperAdminOnlyBank(b)),
    [isStrictSuper]
  );
  const assignedBranchMeta = useMemo(
    () =>
      resolveBranchMeta(
        effectiveUser?.branchId || currentUser?.branchId,
        effectiveUser?.branchName || currentUser?.branchName
      ),
    [effectiveUser?.branchId, effectiveUser?.branchName, currentUser?.branchId, currentUser?.branchName]
  );

  const schema = useMemo(() => getBankFormSchema(bankName), [bankName]);
  const allFields = useMemo(
    () => schema.sections.flatMap((section) => section.fields),
    [schema]
  );
  const hasDefinedFields = allFields.length > 0;

  const [values, setValues] = useState<Record<string, any>>(() => {
    const initial: Record<string, any> = {};
    const existingBsd =
      initialRecord?.bank_specific_data && typeof initialRecord.bank_specific_data === 'object'
        ? initialRecord.bank_specific_data
        : {};
    allFields.forEach((field) => {
      const rawVal =
        existingBsd[field.name] ??
        initialRecord?.[field.name] ??
        (field.canonicalKey ? initialRecord?.[field.canonicalKey] : undefined);
      initial[field.name] = rawVal ?? (field.type === 'checkbox' ? false : '');
    });
    return initial;
  });

  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!isStrictSuper && isSuperAdminOnlyBank(bankName)) {
    return (
      <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 max-w-md w-full p-8 text-center space-y-4">
          <div className="w-12 h-12 mx-auto rounded-full bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-center justify-center text-amber-600 dark:text-amber-400">
            <Lock className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Access Restricted</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {bankName} files are currently restricted to Super Admin users.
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
      </div>
    );
  }

  const handleFieldChange = (field: BankFormFieldDefinition, nextVal: any) => {
    setValues((prev) => ({ ...prev, [field.name]: nextVal }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasDefinedFields) return;
    setErrorMessage(null);

    const missingRequired = allFields.filter((field) => {
      if (!field.required) return false;
      const val = values[field.name];
      if (field.type === 'checkbox') return !val;
      return String(val ?? '').trim() === '';
    });
    if (missingRequired.length > 0) {
      setErrorMessage(
        `Please complete required fields: ${missingRequired.map((f) => f.label).join(', ')}.`
      );
      return;
    }

    const branchName =
      String(
        values.branch ||
          initialRecord?.branch ||
          effectiveUser?.branchName ||
          assignedBranchMeta.name ||
          'Kampala Central (Head Office)'
      ).trim();
    const branchMeta = resolveBranchMeta(
      initialRecord?.branch_id || assignedBranchMeta.id,
      branchName
    );

    const targetCheckRecord = isEditMode
      ? { ...initialRecord, branch: branchName, branch_id: branchMeta.id }
      : { branch: branchName, branch_id: branchMeta.id };

    if (!canUserModifyMortgage(effectiveUser, targetCheckRecord)) {
      const assigned =
        effectiveUser?.branchName || currentUser?.branchName || 'your assigned branch';
      const msg = `Permission Denied: You can only ${isEditMode ? 'edit' : 'create'} mortgage records within your assigned branch (${assigned}).`;
      setErrorMessage(msg);
      showCleanMessage(msg, 'warning');
      return;
    }

    const existingBsd =
      initialRecord?.bank_specific_data && typeof initialRecord.bank_specific_data === 'object'
        ? initialRecord.bank_specific_data
        : {};
    const bankSpecificData: Record<string, any> = {
      ...existingBsd,
      ...values,
    };

    const canonicalMapped: Record<string, any> = {};
    allFields.forEach((field) => {
      if (field.canonicalKey && values[field.name] !== undefined) {
        canonicalMapped[field.canonicalKey] =
          field.type === 'number'
            ? Number(values[field.name]) || 0
            : values[field.name];
      }
    });

    const recordYear =
      Number(canonicalMapped.record_year || initialRecord?.record_year) ||
      new Date().getFullYear();
    const monthSheet =
      String(
        canonicalMapped.month_sheet ||
          initialRecord?.month_sheet ||
          (defaultMonth && MONTHS.includes(defaultMonth)
            ? defaultMonth
            : MONTHS[new Date().getMonth()])
      ).trim();
    const cleanStatus = normalizeMortgageStatus(
      canonicalMapped.status || initialRecord?.status || 'Active'
    );

    const payload: Record<string, any> = {
      ...(isEditMode ? initialRecord : {}),
      ...canonicalMapped,
      client_bank_name: bankName,
      branch: branchMeta.name,
      branch_id: branchMeta.id,
      record_year: recordYear,
      month_sheet: monthSheet,
      status: cleanStatus,
      bank_specific_data: bankSpecificData,
    };

    setSaving(true);
    try {
      const isFtb = isFinanceTrustBank(bankName);
      const isOpb = isOpportunityBank(bankName);
      const res = isFtb
        ? isEditMode
          ? await FtbMortgageService.updateFtbMortgage(initialRecord.id, payload, effectiveUser, initialRecord)
          : await FtbMortgageService.insertFtbMortgage(payload, effectiveUser)
        : isOpb
          ? isEditMode
            ? await OpbMortgageService.updateOpbMortgage(initialRecord.id, payload, effectiveUser, initialRecord)
            : await OpbMortgageService.insertOpbMortgage(payload, effectiveUser)
          : isEditMode
            ? await MortgageService.updateMortgage(initialRecord.id, payload, effectiveUser, initialRecord)
            : await MortgageService.insertMortgage(payload, effectiveUser);

      if (res.success && res.cloudSaved) {
        showCleanMessage(
          isEditMode
            ? `${bankName} mortgage record updated.`
            : `${bankName} mortgage record saved.`,
          'success'
        );
        onSuccess(res.data || payload, { cloudSaved: true });
        onClose();
      } else if (res.success) {
        setErrorMessage(
          res.cloudError
            ? `Saved to server register, but central database sync failed: ${res.cloudError}`
            : 'Saved to server register, but central database sync could not be confirmed.'
        );
        onSuccess(res.data || payload, {
          cloudSaved: false,
          cloudError: res.cloudError,
        });
      } else {
        setErrorMessage(res.error || res.cloudError || 'Failed to save mortgage record.');
      }
    } catch (err: any) {
      console.error(`[BlankBankMortgageForm:${bankName}] Save error:`, err);
      setErrorMessage(err?.message || 'Failed to save mortgage record.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Modal Header */}
        <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 px-6 py-4 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/10 border border-white/20 flex items-center justify-center text-slate-200">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-white/15 text-slate-100 border border-white/20">
                  {bankName}
                </span>
                <span className="text-[11px] text-slate-300">
                  {hasDefinedFields ? 'Bank Mortgage Form' : 'Blank Form Structure'}
                </span>
              </div>
              <h2 className="text-base font-bold text-white tracking-wide mt-0.5">
                {isEditMode ? `Edit ${bankName} Mortgage` : `New ${bankName} Mortgage`}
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

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5">
          {errorMessage && (
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {allowBankSelection && onBankChange && !isEditMode && (
            <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/80 rounded-xl p-4">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Lending Partner / Bank
              </label>
              <select
                value={bankName}
                onChange={(e) => onBankChange(e.target.value)}
                className="w-full sm:w-80 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
              >
                {visibleBanks.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
          )}

          {!hasDefinedFields ? (
            <div className="border border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-8 text-center bg-slate-50/70 dark:bg-slate-800/30 space-y-2">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                {bankName} Form Structure Not Yet Configured
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                This bank currently has a blank mortgage form structure with no fields defined yet.
                Existing records remain preserved intact until {bankName}&apos;s fields are configured.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {schema.sections.map((section) => (
                <div
                  key={section.id}
                  className="bg-slate-50/60 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 rounded-xl p-4 space-y-3"
                >
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                      {section.title}
                    </h3>
                    {section.description && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {section.description}
                      </p>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {section.fields.map((field) => (
                      <div
                        key={field.name}
                        className={field.colSpan === 2 ? 'sm:col-span-2' : undefined}
                      >
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                          {field.label}
                          {field.required && <span className="text-rose-500 ml-0.5">*</span>}
                        </label>
                        {field.type === 'select' ? (
                          <select
                            value={values[field.name] ?? ''}
                            onChange={(e) => handleFieldChange(field, e.target.value)}
                            required={field.required}
                            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                          >
                            <option value="">Select {field.label}</option>
                            {(field.options || []).map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        ) : field.type === 'textarea' ? (
                          <textarea
                            rows={3}
                            value={values[field.name] ?? ''}
                            onChange={(e) => handleFieldChange(field, e.target.value)}
                            placeholder={field.placeholder}
                            required={field.required}
                            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                          />
                        ) : field.type === 'checkbox' ? (
                          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                            <input
                              type="checkbox"
                              checked={Boolean(values[field.name])}
                              onChange={(e) => handleFieldChange(field, e.target.checked)}
                              className="rounded border-slate-300 dark:border-slate-700"
                            />
                            <span>{field.placeholder || field.label}</span>
                          </label>
                        ) : (
                          <input
                            type={field.type}
                            value={values[field.name] ?? ''}
                            onChange={(e) => handleFieldChange(field, e.target.value)}
                            placeholder={field.placeholder}
                            required={field.required}
                            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Footer */}
          <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-slate-200/80 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold transition"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={!hasDefinedFields || saving}
              className="px-4 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{isEditMode ? 'Save Changes' : 'Save Mortgage'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default BlankBankMortgageForm;
