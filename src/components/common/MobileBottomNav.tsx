import React from 'react';
import { useApp, NavigationTab } from '../../context/AppContext';
import { isUserAdmin, getEffectiveUser } from '../../lib/supabase';
import { isSuperAdminUser, isManagingPartnerUser } from '../../lib/hrSupabase';
import {
  Briefcase,
  CalendarDays,
  FolderOpen,
  Network,
  Menu,
  LayoutDashboard,
} from 'lucide-react';

export const MobileBottomNav: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    cases,
    hearings,
    documents,
    branches,
    setIsMobileMenuOpen,
    currentUser,
    userPermissions,
  } = useApp();

  const effectiveUser = getEffectiveUser(currentUser);
  const isAdmin = isUserAdmin(effectiveUser);
  const isSuperAdmin = isSuperAdminUser(effectiveUser);
  const isManagingPartner = isManagingPartnerUser(effectiveUser);
  const scheduledHearingsCount = hearings.filter((h) => h.status === 'Scheduled').length;
  const branchScopedCasesCount = React.useMemo(() => {
    if (userPermissions.canViewAllBranches) return cases.length;
    const targetBranch = branches.find((b) => b.id === currentUser.branchId);
    const targetCity = targetBranch?.city?.toLowerCase() || '';
    const targetName = (targetBranch?.name || currentUser.branchName || '').toLowerCase();
    return cases.filter((c) => {
      const bId = c.branchId;
      const bName = (c.branch || c.branchName || '').toLowerCase();
      return (
        (currentUser.branchId && bId === currentUser.branchId) ||
        (targetCity && bName.includes(targetCity)) ||
        (targetName && bName.includes(targetName))
      );
    }).length;
  }, [cases, branches, currentUser.branchId, currentUser.branchName, userPermissions.canViewAllBranches]);

  return (
    <nav
      aria-label="Mobile Navigation"
      className="fixed bottom-0 inset-x-0 z-40 bg-white/95 dark:bg-[#1D232A]/95 backdrop-blur-md border-t border-[#D9DFE6] dark:border-[#2E3742] px-2 py-1 flex items-center justify-around shadow-lg lg:hidden no-print"
    >
      {/* Dashboard Tab */}
      <button
        onClick={() => setActiveTab('dashboard')}
        className={`flex-1 py-1 px-1 flex flex-col items-center justify-center min-h-[44px] rounded-lg transition-colors ${
          activeTab === 'dashboard'
            ? 'text-[#0070F2] dark:text-[#4DB1FF] font-bold'
            : 'text-[#556B82] hover:text-[#1D2D3E] dark:hover:text-white'
        }`}
      >
        <LayoutDashboard className="w-5 h-5 mb-0.5" />
        <span className="text-[10px] leading-tight">Dashboard</span>
      </button>

      {/* Cases Tab */}
      <button
        onClick={() => setActiveTab('catalogue')}
        className={`flex-1 py-1 px-1 flex flex-col items-center justify-center min-h-[44px] rounded-lg transition-colors relative ${
          activeTab === 'catalogue'
            ? 'text-[#0070F2] dark:text-[#4DB1FF] font-bold'
            : 'text-[#556B82] hover:text-[#1D2D3E] dark:hover:text-white'
        }`}
      >
        <Briefcase className="w-5 h-5 mb-0.5" />
        <span className="text-[10px] leading-tight">Cases</span>
        {branchScopedCasesCount > 0 && (
          <span className="absolute top-1 right-1/4 translate-x-2 text-[9px] font-mono tabular-nums bg-[#0070F2] text-white rounded-[4px] px-1 min-w-[16px] text-center">
            {branchScopedCasesCount}
          </span>
        )}
      </button>

      {/* Cause List / Diary Tab */}
      <button
        onClick={() => setActiveTab('causelist')}
        className={`flex-1 py-1 px-1 flex flex-col items-center justify-center min-h-[44px] rounded-lg transition-colors relative ${
          activeTab === 'causelist'
            ? 'text-[#0070F2] dark:text-[#4DB1FF] font-bold'
            : 'text-[#556B82] hover:text-[#1D2D3E] dark:hover:text-white'
        }`}
      >
        <CalendarDays className="w-5 h-5 mb-0.5" />
        <span className="text-[10px] leading-tight">Diary</span>
        {scheduledHearingsCount > 0 && (
          <span className="absolute top-1 right-1/4 translate-x-2 text-[9px] font-mono tabular-nums bg-[#1B2A38] dark:bg-[#0070F2] text-white font-bold rounded-[4px] px-1 min-w-[16px] text-center">
            {scheduledHearingsCount}
          </span>
        )}
      </button>

      {/* Pleadings / Documents Tab - Super Admins and Managing Partner */}
      {(isSuperAdmin || isManagingPartner) && (
        <button
          onClick={() => setActiveTab('documents')}
          className={`flex-1 py-1 px-1 flex flex-col items-center justify-center min-h-[44px] rounded-lg transition-colors relative ${
            activeTab === 'documents'
              ? 'text-[#0070F2] dark:text-[#4DB1FF] font-bold'
              : 'text-[#556B82] hover:text-[#1D2D3E] dark:hover:text-white'
          }`}
        >
          <FolderOpen className="w-5 h-5 mb-0.5" />
          <span className="text-[10px] leading-tight">Docs</span>
          {documents.length > 0 && (
            <span className="absolute top-1 right-1/4 translate-x-2 text-[9px] font-mono tabular-nums bg-[#188918] text-white rounded-[4px] px-1 min-w-[16px] text-center">
              {documents.length}
            </span>
          )}
        </button>
      )}

      {/* Branch Circuits Tab - Strictly restricted to Super Admins / Admins only */}
      {isAdmin && (
        <button
          onClick={() => setActiveTab('synchub')}
          className={`hidden sm:flex flex-1 py-1 px-1 flex-col items-center justify-center min-h-[44px] rounded-lg transition-colors ${
            activeTab === 'synchub'
              ? 'text-[#0070F2] dark:text-[#4DB1FF] font-bold'
              : 'text-[#556B82] hover:text-[#1D2D3E] dark:hover:text-white'
          }`}
        >
          <Network className="w-5 h-5 mb-0.5" />
          <span className="text-[10px] leading-tight">Circuits</span>
        </button>
      )}

      {/* Full Menu Drawer Trigger */}
      <button
        onClick={() => setIsMobileMenuOpen(true)}
        className="flex-1 py-1 px-1 flex flex-col items-center justify-center min-h-[44px] rounded-lg text-[#556B82] hover:text-[#0070F2] dark:hover:text-[#4DB1FF] transition-colors"
      >
        <Menu className="w-5 h-5 mb-0.5 text-[#1D2D3E] dark:text-slate-300" />
        <span className="text-[10px] leading-tight font-medium">Menu</span>
      </button>
    </nav>
  );
};
