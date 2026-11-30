import React from 'react';
import { canAccessHrManagement, ActiveUser } from '../lib/hrSupabase';
import { HrModuleEntry, type HrModuleEntryProps } from './HrModuleBundle';

/**
 * Renders the HR module for Super Admins, HR Managers, and Admin & Finance Assistants.
 */
export function LockedHrModule({
  currentUser,
  ...rest
}: { currentUser: ActiveUser | null } & Omit<HrModuleEntryProps, 'currentUser' | 'gateForSuperAdmin'>) {
  if (!canAccessHrManagement(currentUser)) {
    return null;
  }

  return <HrModuleEntry currentUser={currentUser} gateForSuperAdmin={true} {...rest} />;
}

