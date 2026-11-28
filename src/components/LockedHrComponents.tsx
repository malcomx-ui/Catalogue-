import React from 'react';
import { canAccessHrManagement, ActiveUser } from '../lib/hrSupabase';
import { HrModuleEntry } from './HrModuleBundle';

/**
 * Renders the HR module for Super Admins and HR Managers.
 */
export function LockedHrModule({ currentUser }: { currentUser: ActiveUser | null }) {
  if (!canAccessHrManagement(currentUser)) {
    return null;
  }

  return <HrModuleEntry currentUser={currentUser} gateForSuperAdmin={true} />;
}

