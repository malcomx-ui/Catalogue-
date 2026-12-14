import React, { useEffect } from 'react';
import { BankWorkspace } from '../BankWorkspace';
import { FtbWorkspace } from '../mortgages/ftb/FtbWorkspace';
import { OpbWorkspace } from '../mortgages/opb/OpbWorkspace';
import { useApp } from '../../context/AppContext';
import { getEffectiveUser, isStrictSuperAdmin } from '../../lib/supabase';
import {
  isSuperAdminOnlyBank,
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
  const canSeeRestrictedBanks = isStrictSuperAdmin(getEffectiveUser(currentUser));

  useEffect(() => {
    if (selectedMortgageBank && isSuperAdminOnlyBank(selectedMortgageBank) && !canSeeRestrictedBanks) {
      setSelectedMortgageBank('Centenary Bank');
    }
  }, [selectedMortgageBank, canSeeRestrictedBanks, setSelectedMortgageBank]);

  const effectiveBank =
    selectedMortgageBank && (!isSuperAdminOnlyBank(selectedMortgageBank) || canSeeRestrictedBanks)
      ? selectedMortgageBank
      : 'Centenary Bank';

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

