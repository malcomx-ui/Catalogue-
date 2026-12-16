import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Lock, Send, RefreshCw, Clock, CheckCircle2, XCircle, Loader2, ShieldAlert, Building2, FileText, Landmark } from 'lucide-react';
import { BankWorkspace } from '../BankWorkspace';
import { FtbWorkspace } from '../mortgages/ftb/FtbWorkspace';
import { OpbWorkspace } from '../mortgages/opb/OpbWorkspace';
import { useApp } from '../../context/AppContext';
import {
  getEffectiveUser,
  isStrictSuperAdmin,
  hasBuiltInMortgageViewAccess,
  resolveBranchMeta,
} from '../../lib/supabase';
import {
  MortgageAccessService,
  MortgageAccessRequestRecord,
  MORTGAGE_ACCESS_UPDATED_EVENT,
  resolveEffectiveApprovedBanks,
  canonicalizeMortgageBankName,
  GrantableMortgageBank,
} from '../../services/mortgageAccessService';
import { showCleanMessage } from '../../utils/notification';
import {
  canUserAccessMortgageBank,
  getDefaultMortgageBankForUser,
  isFinanceTrustBank,
  isOpportunityBank,
} from '../mortgages/banks/bankConfigs';

export const MortgagesModule: React.FC = () => {
  const {
    currentUser,
    mortgageAction,
    mortgageActionNonce,
    selectedMortgageBank,
    setSelectedMortgageBank,
    setActiveTab,
  } = useApp();
  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const hasBuiltInAccess = hasBuiltInMortgageViewAccess(effectiveUser);
  const canSeeRestrictedBanks = isStrictSuperAdmin(effectiveUser);
  const assignedBranchMeta = useMemo(
    () =>
      resolveBranchMeta(
        effectiveUser?.branchId || (effectiveUser as any)?.branch_id,
        effectiveUser?.branchName || (effectiveUser as any)?.branch_name || (effectiveUser as any)?.branch
      ),
    [effectiveUser]
  );

  const [checkingAccess, setCheckingAccess] = useState<boolean>(() => !hasBuiltInAccess);
  const [hasViewAccess, setHasViewAccess] = useState<boolean>(() => hasBuiltInAccess);
  const [grantedBanks, setGrantedBanks] = useState<GrantableMortgageBank[]>([]);
  const [latestRequest, setLatestRequest] = useState<MortgageAccessRequestRecord | null>(null);
  const [requestedBank, setRequestedBank] = useState<string>('');
  const [requestedFile, setRequestedFile] = useState<string>('');
  const [requestReason, setRequestReason] = useState<string>('');
  const [submittingRequest, setSubmittingRequest] = useState<boolean>(false);
  const [refreshingStatus, setRefreshingStatus] = useState<boolean>(false);
  const appliedGrantedBankRef = useRef<string>('');

  const checkAccess = useCallback(
    async (forceRefresh = false) => {
      if (hasBuiltInMortgageViewAccess(effectiveUser)) {
        setHasViewAccess(true);
        setGrantedBanks([]);
        setCheckingAccess(false);
        return;
      }
      if (!forceRefresh) {
        setCheckingAccess((prev) => prev || !hasViewAccess);
      } else {
        setRefreshingStatus(true);
      }
      try {
        const res = await MortgageAccessService.checkMyAccess(effectiveUser, forceRefresh);
        const resolvedBanks = res.hasViewAccess
          ? res.approvedBanks || resolveEffectiveApprovedBanks(res.latestRequest)
          : [];
        setGrantedBanks(resolvedBanks);
        setHasViewAccess(Boolean(res.hasViewAccess && resolvedBanks.length > 0));
        setLatestRequest(res.latestRequest || null);
      } catch {
        setGrantedBanks([]);
        setHasViewAccess(false);
      } finally {
        setCheckingAccess(false);
        setRefreshingStatus(false);
      }
    },
    [effectiveUser, hasViewAccess]
  );

  useEffect(() => {
    setHasViewAccess(hasBuiltInAccess);
    setGrantedBanks([]);
    setCheckingAccess(!hasBuiltInAccess);
    appliedGrantedBankRef.current = '';
    if (!hasBuiltInAccess) {
      void checkAccess(false);
    }
  }, [hasBuiltInAccess, effectiveUser?.id, effectiveUser?.email]);

  useEffect(() => {
    if (latestRequest?.requested_bank && !requestedBank) {
      setRequestedBank(latestRequest.requested_bank);
    }
    if (latestRequest?.requested_file && !requestedFile) {
      setRequestedFile(latestRequest.requested_file);
    }
  }, [latestRequest?.id, latestRequest?.requested_bank, latestRequest?.requested_file]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onUpdated = () => {
      void checkAccess(true);
    };
    window.addEventListener(MORTGAGE_ACCESS_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(MORTGAGE_ACCESS_UPDATED_EVENT, onUpdated);
  }, [checkAccess]);

  const defaultAllowedBank = useMemo(() => {
    if (!hasBuiltInAccess && grantedBanks.length > 0) {
      return grantedBanks[0];
    }
    return getDefaultMortgageBankForUser(effectiveUser);
  }, [effectiveUser, hasBuiltInAccess, grantedBanks]);

  const isSelectedBankAllowedForViewer = useCallback(
    (bank?: string | null): boolean => {
      if (!bank) return false;
      if (canSeeRestrictedBanks) return true;
      if (hasBuiltInAccess) {
        return canUserAccessMortgageBank(effectiveUser, bank);
      }
      const canonical = canonicalizeMortgageBankName(bank);
      return Boolean(canonical && grantedBanks.includes(canonical));
    },
    [canSeeRestrictedBanks, hasBuiltInAccess, effectiveUser, grantedBanks]
  );

  useEffect(() => {
    if (!hasViewAccess) return;
    if (!hasBuiltInAccess && grantedBanks.length > 0) {
      const selectedCanonical = canonicalizeMortgageBankName(selectedMortgageBank);
      const grantKey = `${latestRequest?.id || ''}:${grantedBanks.join(',')}`;
      if (!selectedCanonical || !grantedBanks.includes(selectedCanonical)) {
        appliedGrantedBankRef.current = grantKey;
        setSelectedMortgageBank(grantedBanks[0]);
        return;
      }
      if (appliedGrantedBankRef.current !== grantKey) {
        appliedGrantedBankRef.current = grantKey;
      }
      return;
    }
    if (!selectedMortgageBank || !canUserAccessMortgageBank(effectiveUser, selectedMortgageBank)) {
      setSelectedMortgageBank(defaultAllowedBank);
    }
  }, [
    hasViewAccess,
    hasBuiltInAccess,
    grantedBanks,
    latestRequest?.id,
    selectedMortgageBank,
    effectiveUser,
    defaultAllowedBank,
    setSelectedMortgageBank,
  ]);

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanBank = requestedBank.trim();
    const cleanFile = requestedFile.trim();
    if (!cleanBank) {
      showCleanMessage('Please enter the Bank you want to view.', 'warning');
      return;
    }
    setSubmittingRequest(true);
    try {
      const res = await MortgageAccessService.submitViewAccessRequest(effectiveUser, {
        requestedBank: cleanBank,
        requestedBranchId: assignedBranchMeta.id,
        requestedBranchName: assignedBranchMeta.name,
        requestedFile: cleanFile,
        reason: requestReason.trim(),
      });
      if (res.success && res.data) {
        setLatestRequest(res.data);
        setRequestReason('');
        showCleanMessage(
          'Your view access request has been submitted for authorization review.',
          'success'
        );
      } else {
        showCleanMessage(
          res.error || 'Could not submit view access request. Please try again.',
          'warning'
        );
      }
    } finally {
      setSubmittingRequest(false);
    }
  };

  if (checkingAccess && !hasViewAccess) {
    return (
      <div className="w-full min-h-[500px] flex flex-col items-center justify-center gap-3 text-xs text-[#556B82] dark:text-[#8A9DB2]">
        <Loader2 className="w-6 h-6 animate-spin text-[#0070F2]" />
        <span>Verifying Mortgages module access...</span>
      </div>
    );
  }

  if (!hasViewAccess) {
    const reqStatus = latestRequest?.status;
    const isPending = reqStatus === 'Pending';
    const isRejected = reqStatus === 'Rejected';
    const isRevoked = reqStatus === 'Revoked';

    return (
      <div className="w-full min-h-[520px] flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-lg w-full bg-white dark:bg-[#1D232A] rounded-2xl border border-[#D9DFE6] dark:border-[#2E3742] shadow-sm overflow-hidden">
          <div className="bg-[#1B2A38] px-6 py-5 text-white flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-amber-500/20 border border-amber-400/35 flex items-center justify-center text-amber-300 shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-white tracking-tight">
                Restricted Access — Data Safeguard Active
              </h1>
              <p className="text-xs text-[#B5C4D4] mt-0.5">
                Confidential mortgage register access requires account authorization.
              </p>
            </div>
          </div>

          <div className="p-6 space-y-5 text-xs">
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 text-[#556B82] dark:text-[#B5C4D4] leading-relaxed flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-[#0070F2] shrink-0 mt-0.5" />
              <span>
                As a security measure to protect confidential records and system data, no mortgage registers or client files are visible until view access is authorized for your account.
              </span>
            </div>

            {latestRequest && (
              <div
                className={`p-4 rounded-xl border space-y-2 ${
                  isPending
                    ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200'
                    : isRejected || isRevoked
                    ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/60 text-rose-900 dark:text-rose-200'
                    : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wider text-[11px]">
                    {isPending ? (
                      <Clock className="w-3.5 h-3.5" />
                    ) : isRejected || isRevoked ? (
                      <XCircle className="w-3.5 h-3.5" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isPending
                        ? 'Request Status: Pending Authorization Review'
                        : isRejected
                        ? 'Request Status: Declined'
                        : isRevoked
                        ? 'Request Status: View Access Revoked'
                        : 'Request Status: Approved'}
                    </span>
                  </span>
                  {latestRequest.requested_at && (
                    <span className="text-[11px] opacity-80 font-mono tabular-nums">
                      {String(latestRequest.requested_at).slice(0, 10)}
                    </span>
                  )}
                </div>
                {(latestRequest.requested_bank ||
                  latestRequest.requested_branch_name ||
                  latestRequest.requested_file) && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-[11px]">
                    {latestRequest.requested_bank && (
                      <div>
                        <span className="opacity-75 block">Bank</span>
                        <span className="font-semibold break-words">{latestRequest.requested_bank}</span>
                      </div>
                    )}
                    {latestRequest.requested_branch_name && (
                      <div>
                        <span className="opacity-75 block">Firm Branch</span>
                        <span className="font-semibold">{latestRequest.requested_branch_name}</span>
                      </div>
                    )}
                    {latestRequest.requested_file && (
                      <div>
                        <span className="opacity-75 block">File</span>
                        <span className="font-semibold break-words">{latestRequest.requested_file}</span>
                      </div>
                    )}
                  </div>
                )}
                {latestRequest.reason && (
                  <p className="text-[11px] opacity-90">
                    Your note: &ldquo;{latestRequest.reason}&rdquo;
                  </p>
                )}
                {latestRequest.review_notes && (
                  <p className="text-[11px] font-medium">
                    Reviewer note: {latestRequest.review_notes}
                  </p>
                )}
              </div>
            )}

            {!isPending && (
              <form onSubmit={handleSubmitRequest} className="space-y-3.5">
                <div>
                  <label
                    htmlFor="mortgage-access-bank"
                    className="block font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1.5"
                  >
                    Bank <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <Landmark className="w-3.5 h-3.5 text-[#556B82] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="mortgage-access-bank"
                      type="text"
                      required
                      value={requestedBank}
                      onChange={(e) => setRequestedBank(e.target.value)}
                      placeholder="Enter bank name (e.g., Opportunity Bank, Finance Trust Bank)..."
                      className="w-full rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#171C22] pl-8 pr-3 py-2 text-xs text-[#1D2D3E] dark:text-[#EAECEE] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="mortgage-access-branch"
                    className="block font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1.5"
                  >
                    Firm Branch <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <Building2 className="w-3.5 h-3.5 text-[#556B82] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="mortgage-access-branch"
                      type="text"
                      readOnly
                      disabled
                      aria-readonly="true"
                      value={assignedBranchMeta.name}
                      className="w-full rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-slate-100 dark:bg-[#14191F] pl-8 pr-8 py-2 text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] cursor-not-allowed opacity-90"
                    />
                    <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-1">
                    Locked to your assigned firm branch ({assignedBranchMeta.name}). Requests for other firm branches are not permitted.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="mortgage-access-file"
                    className="block font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1.5"
                  >
                    File (Optional)
                  </label>
                  <div className="relative">
                    <FileText className="w-3.5 h-3.5 text-[#556B82] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="mortgage-access-file"
                      type="text"
                      value={requestedFile}
                      onChange={(e) => setRequestedFile(e.target.value)}
                      placeholder="Enter PRN, borrower name, or file reference (optional)..."
                      className="w-full rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#171C22] pl-8 pr-3 py-2 text-xs text-[#1D2D3E] dark:text-[#EAECEE] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="mortgage-access-reason"
                    className="block font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1.5"
                  >
                    Reason for View Access (Optional)
                  </label>
                  <textarea
                    id="mortgage-access-reason"
                    rows={2}
                    value={requestReason}
                    onChange={(e) => setRequestReason(e.target.value)}
                    placeholder="Briefly describe why you need view access..."
                    className="w-full rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#171C22] px-3 py-2 text-xs text-[#1D2D3E] dark:text-[#EAECEE] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0070F2]"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void checkAccess(true)}
                    disabled={refreshingStatus}
                    className="px-3.5 py-2 rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshingStatus ? 'animate-spin' : ''}`} />
                    <span>Refresh Access</span>
                  </button>
                  <button
                    type="submit"
                    disabled={submittingRequest || !requestedBank.trim()}
                    className="px-4 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  >
                    {submittingRequest ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {submittingRequest
                        ? 'Submitting Request...'
                        : isRejected || isRevoked
                        ? 'Submit New Request'
                        : 'Request View Access'}
                    </span>
                  </button>
                </div>
              </form>
            )}

            {isPending && (
              <div className="flex items-center justify-between gap-3 pt-1">
                <span className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                  Your view access request is awaiting authorization review.
                </span>
                <button
                  type="button"
                  onClick={() => void checkAccess(true)}
                  disabled={refreshingStatus}
                  className="px-3.5 py-2 rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 font-semibold inline-flex items-center gap-1.5 transition cursor-pointer shrink-0 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshingStatus ? 'animate-spin' : ''}`} />
                  <span>Check Status</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const effectiveBank =
    selectedMortgageBank && isSelectedBankAllowedForViewer(selectedMortgageBank)
      ? selectedMortgageBank
      : defaultAllowedBank;

  const handleBack = () => {
    setActiveTab('dashboard');
  };

  return (
    <div className="w-full min-w-0 h-full min-h-[500px] flex flex-col">
      {isFinanceTrustBank(effectiveBank) ? (
        <FtbWorkspace
          key="ftb"
          currentUser={currentUser}
          externalAction={mortgageAction}
          externalActionNonce={mortgageActionNonce}
          onBack={handleBack}
        />
      ) : isOpportunityBank(effectiveBank) ? (
        <OpbWorkspace
          key="opb"
          currentUser={currentUser}
          externalAction={mortgageAction}
          externalActionNonce={mortgageActionNonce}
          onBack={handleBack}
        />
      ) : (
        <BankWorkspace
          key={effectiveBank}
          bankName={effectiveBank}
          currentUser={currentUser}
          externalAction={mortgageAction}
          externalActionNonce={mortgageActionNonce}
          onBack={handleBack}
        />
      )}
    </div>
  );
};

export default MortgagesModule;
