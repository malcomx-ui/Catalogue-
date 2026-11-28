import React from 'react';
import { isSuperAdminUser, ActiveUser } from '../lib/hrSupabase';
import { HrModuleEntry } from './HrModuleBundle';

/**
 * Renders the HR module ONLY for Super Admins during development/testing.
 */
export function LockedHrModule({ currentUser }: { currentUser: ActiveUser | null }) {
  if (!isSuperAdminUser(currentUser)) {
    return null;
  }

  // gateForSuperAdmin={true} ensures staff tabs never mount even if called directly
  return <HrModuleEntry currentUser={currentUser} gateForSuperAdmin={true} />;
}

