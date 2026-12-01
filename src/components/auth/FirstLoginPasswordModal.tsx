import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import {
  cacheUserProfile,
  canUserViewAllBranches,
  isAdminFinanceAssistant,
  isFinanceAssistant,
} from '../../lib/supabase';
import {
  canAccessHrManagement,
  isManagingPartnerUser,
  isSuperAdminUser,
} from '../../lib/hrSupabase';
import { resolveRoleDisplayTitle } from '../../types';
import { pb, formatPocketBaseError } from '../../lib/pocketbase';
import {
  Lock,
  Key,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  Building2,
  Shield,
  LogOut,
  X,
} from 'lucide-react';

interface FirstLoginPasswordModalProps {
  isOpen: boolean;
  onClose: () => void;
  enforced?: boolean;
}

export const FirstLoginPasswordModal: React.FC<FirstLoginPasswordModalProps> = ({
  isOpen,
  onClose,
  enforced = false,
}) => {
  const { currentUser, setCurrentUser, updateUserPassword, navigateToRoute, logout } = useApp();

  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  if (!isOpen) return null;

  const isEnforced = Boolean(enforced || currentUser.mustChangePassword);
  const hasFirmWideScope = canUserViewAllBranches(currentUser);
  const branchScopeLabel = hasFirmWideScope
    ? 'All Firm Branches (7 Offices)'
    : currentUser.branchName;

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanCurrent = currentPassword.trim();
    const cleanPass = password.trim();
    if (!cleanCurrent) {
      setError('Please enter your current / temporary password.');
      return;
    }
    if (!cleanPass) {
      setError('Please enter a new password.');
      return;
    }
    if (cleanPass.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (cleanPass === cleanCurrent) {
      setError('New password must be different from your temporary password.');
      return;
    }
    if (cleanPass !== confirmPassword.trim()) {
      setError('Passwords do not match. Please verify both fields.');
      return;
    }

    setLoading(true);
    try {
      const targetId = pb.authStore.record?.id || currentUser.id;
      const passRes = await updateUserPassword(targetId, cleanPass, cleanCurrent);
      if (!passRes.success) {
        throw new Error(passRes.error || 'Failed to update password.');
      }

      const updatedUser = {
        ...currentUser,
        mustChangePassword: false,
        temporaryPassword: undefined,
      };
      setCurrentUser(updatedUser);
      cacheUserProfile(updatedUser);

      const shouldOpenHrFinanceAllBranches = Boolean(
        isAdminFinanceAssistant(updatedUser) ||
          isFinanceAssistant(updatedUser) ||
          (canAccessHrManagement(updatedUser) &&
            !isSuperAdminUser(updatedUser) &&
            !isManagingPartnerUser(updatedUser))
      );

      setSuccess(true);
      setTimeout(() => {
        if (shouldOpenHrFinanceAllBranches) {
          navigateToRoute('hr', { branchId: 'all' });
        }
        onClose();
      }, 900);
    } catch (err: any) {
      setError(formatPocketBaseError(err, 'Failed to update password. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  const handleSkip = () => {
    if (isEnforced) return;
    onClose();
  };

  return (
    <div
      className={`fixed inset-0 z-50 ${
        isEnforced ? 'bg-slate-950/90 backdrop-blur-sm' : 'bg-slate-900/60 backdrop-blur-2xs'
      } flex items-center justify-center p-3 sm:p-4 overflow-y-auto font-sans animate-in fade-in duration-200`}
    >
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 p-5 text-white relative">
          {!isEnforced && (
            <button
              type="button"
              onClick={handleSkip}
              className="absolute top-4 right-4 text-slate-400 hover:text-white p-1 rounded-lg transition-colors cursor-pointer"
              title="Skip for now"
            >
              <X className="w-5 h-5" />
            </button>
          )}

          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-400/30 flex items-center justify-center text-amber-400 shrink-0">
              <Key className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold tracking-wider text-amber-300 bg-amber-500/10 px-2.5 py-0.5 rounded-full border border-amber-400/20">
                {isEnforced ? 'Mandatory Security Setup' : 'Security Notice'}
              </span>
              <h2 className="text-base sm:text-lg font-bold mt-1">
                {isEnforced ? 'Set Your New Password' : 'First-Time Login Setup'}
              </h2>
            </div>
          </div>

          <p className="text-xs text-slate-300 mt-2 leading-relaxed">
            Welcome, <strong>{currentUser.name}</strong>.{' '}
            {isEnforced
              ? 'Please replace your temporary password with a private password before accessing your workspace.'
              : 'Your account was provisioned with temporary credentials. You can set a private, permanent password now or continue to your dashboard.'}
          </p>
        </div>

        {/* Assigned Access Profile Card */}
        <div className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200/80 dark:border-slate-800 px-5 py-3 flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Shield className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span className="truncate font-semibold text-slate-900 dark:text-slate-100">
              {resolveRoleDisplayTitle(currentUser.role, currentUser.roleTitle, currentUser.roleId)}
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 shrink-0">
            <Building2 className="w-3.5 h-3.5 text-slate-400" />
            <span className="truncate">{branchScopeLabel}</span>
          </div>
        </div>

        {/* Form Body */}
        <div className="p-5">
          {success ? (
            <div className="text-center py-4 space-y-2">
              <div className="w-12 h-12 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <h3 className="font-bold text-sm text-slate-900 dark:text-slate-100">
                Password Updated Successfully
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isAdminFinanceAssistant(currentUser) || isFinanceAssistant(currentUser)
                  ? 'Opening Firm-Wide Finance & HR across all branches...'
                  : 'Your credentials are secure. Launching your workspace...'}
              </p>
            </div>
          ) : (
            <form onSubmit={handleUpdate} className="space-y-4">
              {error && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="leading-snug">{error}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Current / Temporary Password <span className="text-rose-500">*</span>
                </label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Enter your temporary sign-in password"
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  New Password <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter new private password (min. 8 characters)"
                    className="w-full pl-3 pr-9 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Confirm Password <span className="text-rose-500">*</span>
                </label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-type your new password"
                  className="w-full px-3 py-2 text-xs border border-[#D9DFE6] dark:border-[#2E3742] rounded-md focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2] focus:outline-none bg-white dark:bg-[#171C22] text-[#1D2D3E] dark:text-[#EAECEE]"
                  required
                />
              </div>

              <div className="pt-2 flex flex-col sm:flex-row items-center gap-2.5">
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full sm:flex-1 py-2.5 px-4 bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-50 text-white rounded-md text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>{loading ? 'Securing Password...' : 'Save Password & Continue'}</span>
                </button>

                {isEnforced ? (
                  <button
                    type="button"
                    onClick={logout}
                    className="w-full sm:w-auto py-2.5 px-4 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSkip}
                    className="w-full sm:w-auto py-2.5 px-4 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Continue to Portal
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

